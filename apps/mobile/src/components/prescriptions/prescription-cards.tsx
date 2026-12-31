import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import { ThemedText } from '@/components/themed-text';
import { getPrescription, pickPrescriptionAsset, privateImageSource, PrescriptionPickerError, releasePrescriptionPickerCache, reuploadPrescription, reviewPrescription, uploadPrescriptionForOrder, type Prescription, type PrescriptionAsset } from '@/services/prescriptions';

const statusText: Record<Prescription['status'], string> = {
    PENDING_UPLOAD: 'بانتظار رفع الوصفة', UPLOADED: 'الوصفة بانتظار المراجعة', UNDER_REVIEW: 'الوصفة قيد المراجعة',
    ACCEPTED: 'تم اعتماد الوصفة', REUPLOAD_REQUIRED: 'يلزم إعادة رفع الوصفة',
};

function Button({ title, onPress, disabled }: { title: string; onPress: () => void; disabled?: boolean }) {
    return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.button, disabled && styles.disabled]}>
        <ThemedText style={styles.buttonText}>{title}</ThemedText>
    </Pressable>;
}

function usePrescription(orderId: string) {
    const [prescription, setPrescription] = useState<Prescription | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const requestId = useRef(0);
    const load = useCallback(async () => {
        const id = ++requestId.current;
        setLoading(true); setError(''); setPrescription(null);
        try {
            const result = await getPrescription(orderId);
            if (requestId.current === id) setPrescription(result);
        } catch {
            if (requestId.current === id) setError('تعذر تحميل الوصفة تحققي من الجلسة والاتصال');
        } finally { if (requestId.current === id) setLoading(false); }
    }, [orderId]);
    useFocusEffect(useCallback(() => {
        void load();
        return () => { ++requestId.current; setPrescription(null); };
    }, [load]));
    return { prescription, error, setError, loading, load };
}

function PrivateImage({ url, version, onViewed, onFailed }: { url: string; version: number; onViewed: (version: number) => void; onFailed: () => void }) {
    const [source, setSource] = useState<{ url: string; uri: string; headers?: Record<string, string> }>();
    useEffect(() => {
        let alive = true;
        let release: (() => void) | undefined;
        const controller = new AbortController();
        void privateImageSource(url, controller.signal).then(result => {
            if (!alive) { result.release?.(); return; }
            release = result.release;
            setSource({ url, uri: result.uri, headers: result.headers });
        }).catch(() => { if (alive) onFailed(); });
        return () => { alive = false; controller.abort(); release?.(); };
    }, [url, onFailed]);
    return source && source.url === url ? <Image source={{uri:source.uri,headers:source.headers}} style={styles.image} contentFit="contain" cachePolicy="none" onLoad={() => onViewed(version)} onError={onFailed} /> : null;
}

export function PrescriptionReviewCard({ orderId }: { orderId: string }) {
    const { prescription, error, setError, loading, load } = usePrescription(orderId);
    const [imageVisible, setImageVisible] = useState(false);
    const [viewedVersion, setViewedVersion] = useState<number>();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const version = prescription?.latestVersion?.version;
    const needsReview = prescription?.status === 'UPLOADED' || prescription?.status === 'UNDER_REVIEW';
    const clearImage = useCallback(() => { setImageVisible(false); setViewedVersion(undefined); }, []);
    const showError = useCallback(() => { setError('تعذر عرض الصورة حدّثي الوصفة وحاولي مجدداً'); clearImage(); }, [clearImage, setError]);
    const markViewed = useCallback((v: number) => setViewedVersion(v), []);
    useFocusEffect(useCallback(() => () => { clearImage(); setReason(''); }, [clearImage]));
    const refresh = () => { clearImage(); setReason(''); void load(); };
    const review = async (decision: 'ACCEPT' | 'REUPLOAD') => {
        if (!prescription || !version || !needsReview || viewedVersion !== version || inFlight.current) return;
        if (decision === 'REUPLOAD' && !reason.trim()) { setError('أدخلي سبب طلب إعادة رفع الصورة'); return; }
        inFlight.current = true; setBusy(true); setError('');
        let failed = false;
        try { await reviewPrescription(prescription.id, version, decision, decision === 'REUPLOAD' ? reason.trim() : undefined); }
        catch { failed = true; }
        finally {
            inFlight.current = false; setBusy(false); clearImage(); setReason(''); await load();
            if (failed) setError('تعذر تأكيد مراجعة الوصفة هذه هي أحدث حالة متاحة');
        }
    };
    return <View style={styles.container}>
        <ThemedText style={styles.title}>مراجعة الوصفة الطبية</ThemedText>
        {!!error && <ThemedText style={styles.error}>{error}</ThemedText>}
        {loading ? <ThemedText>جاري تحميل الوصفة</ThemedText> : !prescription ? !error && <ThemedText>لا توجد وصفة مرفقة</ThemedText> : <>
            <ThemedText>{statusText[prescription.status]}</ThemedText>
            <ThemedText>النسخة {version ?? '—'}</ThemedText>
            {!!prescription.latestVersion?.rejectionReason && <ThemedText>{prescription.latestVersion.rejectionReason}</ThemedText>}
            {prescription.downloadUrl && <Button title={imageVisible ? 'إخفاء الصورة' : 'عرض صورة الوصفة'} disabled={busy}
                onPress={() => imageVisible ? clearImage() : setImageVisible(true)} />}
            {imageVisible && prescription.downloadUrl && version != null && <PrivateImage url={prescription.downloadUrl} version={version} onViewed={markViewed} onFailed={showError} />}
            {needsReview && <>
                <ThemedText>اطّلعي على أحدث صورة قبل اتخاذ القرار</ThemedText>
                <Button title="اعتماد الوصفة" disabled={busy || viewedVersion !== version || !version || !imageVisible} onPress={() => void review('ACCEPT')} />
                <TextInput value={reason} onChangeText={setReason} placeholder="سبب إعادة رفع الوصفة" maxLength={1000} editable={!busy} multiline style={styles.input} />
                <Button title="طلب إعادة رفع الوصفة" disabled={busy || viewedVersion !== version || !version || !imageVisible || !reason.trim()} onPress={() => void review('REUPLOAD')} />
            </>}
        </>}
        <Button title="تحديث حالة الوصفة" disabled={busy || loading} onPress={refresh} />
    </View>;
}

export function CustomerPrescriptionCard({ orderId, required = false }: { orderId: string; required?: boolean }) {
    const { prescription, error, setError, loading, load } = usePrescription(orderId);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const [imageVisible, setImageVisible] = useState(false);
    const clearImage = useCallback(() => setImageVisible(false), []);
    const showError = useCallback(() => { clearImage(); setError('تعذر عرض الصورة حدّثي الوصفة وحاولي مجدداً'); }, [clearImage, setError]);
    const markViewed = useCallback(() => {}, []);
    useFocusEffect(useCallback(() => clearImage, [clearImage]));
    const needsUpload = (!prescription && required) || prescription?.status === 'REUPLOAD_REQUIRED' || prescription?.status === 'PENDING_UPLOAD';
    const [pendingAsset, setPendingAsset] = useState<PrescriptionAsset>();
    const currentAsset = useRef<PrescriptionAsset | undefined>(undefined);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; void releasePrescriptionPickerCache(currentAsset.current); currentAsset.current = undefined; };
    }, []);
    const replaceAsset = useCallback((asset: PrescriptionAsset | undefined) => {
        const previous = currentAsset.current;
        currentAsset.current = asset;
        if (mounted.current) setPendingAsset(asset);
        if (previous && previous.uri !== asset?.uri) void releasePrescriptionPickerCache(previous);
    }, []);
    // A lost upload response may have succeeded. Refreshing confirmed metadata
    // is sufficient to retire the pending selection without guessing or duplicate writes.
    useEffect(() => {
        if (!loading && prescription && !needsUpload && currentAsset.current) replaceAsset(undefined);
    }, [loading, prescription, needsUpload, replaceAsset]);
    const upload = async (retry = false) => {
        if (inFlight.current || !needsUpload) return;
        inFlight.current = true; setBusy(true); setError('');
        try {
            const asset = retry ? currentAsset.current : await pickPrescriptionAsset();
            if (!asset) return;
            if (!mounted.current) { await releasePrescriptionPickerCache(asset); return; }
            replaceAsset(asset);
            if (prescription?.status === 'REUPLOAD_REQUIRED') await reuploadPrescription(prescription.id, asset);
            else await uploadPrescriptionForOrder(orderId, asset);
            replaceAsset(undefined); // A 2xx upload response is authoritative.
            if (mounted.current) { clearImage(); await load(); }
        } catch (error) {
            // Preserve the exact image for an explicit retry unless the user
            // discards/replaces it or leaves the screen. No background cleanup.
            if (mounted.current) setError(error instanceof PrescriptionPickerError ? error.message : 'تعذر تأكيد رفع الوصفة حدّثي الحالة قبل إعادة المحاولة');
        } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
    };
    return <View style={styles.container}>
        <ThemedText style={styles.title}>الوصفة الطبية</ThemedText>
        {loading ? <ThemedText>جاري تحميل حالة الوصفة</ThemedText> : <>
            {!!error && <ThemedText style={styles.error}>{error}</ThemedText>}
            <ThemedText>{prescription ? statusText[prescription.status] : required ? 'بانتظار رفع الوصفة' : 'لا توجد وصفة مرفقة'}</ThemedText>
            {!!prescription?.latestVersion?.rejectionReason && <ThemedText>سبب إعادة الرفع: {prescription.latestVersion.rejectionReason}</ThemedText>}
            {prescription?.downloadUrl && <Button title={imageVisible ? 'إخفاء الصورة' : 'عرض صورة الوصفة'} disabled={busy}
                onPress={() => setImageVisible(!imageVisible)} />}
            {imageVisible && prescription?.downloadUrl && prescription.latestVersion && <PrivateImage url={prescription.downloadUrl} version={prescription.latestVersion.version} onViewed={markViewed} onFailed={showError} />}
            {needsUpload && <Button title={busy ? 'جاري الرفع' : pendingAsset ? 'اختيار صورة بديلة' : 'اختيار صورة الوصفة ورفعها'} disabled={busy} onPress={() => void upload()} />}
            {needsUpload && pendingAsset && <><Button title="إعادة محاولة رفع الصورة" disabled={busy} onPress={() => void upload(true)} />
                <Button title="إلغاء اختيار الصورة" disabled={busy} onPress={() => replaceAsset(undefined)} /></>}
        </>}
        <Button title="تحديث حالة الوصفة" onPress={() => { clearImage(); void load(); }} disabled={busy || loading} />
    </View>;
}

const styles = StyleSheet.create({
    container: { gap: 8, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: '#BDE8EF', backgroundColor: '#F1FBFD' },
    title: { fontWeight: '700', fontSize: 16, color: '#16485C', textAlign: 'right' },
    button: { minHeight: 44, padding: 10, borderRadius: 12, backgroundColor: '#087EA4', alignItems: 'center', justifyContent: 'center' },
    buttonText: { color: '#FFFFFF', textAlign: 'center', fontWeight: '700' },
    disabled: { opacity: 0.45 },
    image: { width: '100%', height: 320, borderRadius: 8 },
    input: { borderWidth: 1, borderColor: '#BDE8EF', borderRadius: 8, padding: 12, textAlign: 'right', backgroundColor: '#FFFFFF' },
    error: { color: '#B91C1C', textAlign: 'right' },
});
