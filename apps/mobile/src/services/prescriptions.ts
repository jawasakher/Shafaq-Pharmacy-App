import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { apiRequest } from './api-client';
import { API_BASE_URL } from './api';
import { createPickerUploadLeases, ownedPickerCacheFile } from './prescription-picker-cache';
import { getAuthToken } from '@/lib/auth';
import { MAX_PRESCRIPTION_BYTES, PRESCRIPTION_MIME_TYPES, PrescriptionPickerError, prescriptionMultipart, type MultipartPrescriptionAsset, type PrescriptionMimeType } from './prescription-multipart';
export { PrescriptionPickerError } from './prescription-multipart';

const pickerLeases = createPickerUploadLeases();
export type PrescriptionAsset = MultipartPrescriptionAsset;
export type PrescriptionStatus = 'PENDING_UPLOAD' | 'UPLOADED' | 'UNDER_REVIEW' | 'ACCEPTED' | 'REUPLOAD_REQUIRED';
export type Prescription = {
    id: string;
    orderId: string;
    status: PrescriptionStatus;
    latestVersion: { version: number; status: PrescriptionStatus; rejectionReason: string | null; } | null;
    downloadUrl: string | null;
};

/** Release only an Expo-generated temporary image copy after it is no longer used. */
export async function releasePrescriptionPickerCache(asset: Pick<PrescriptionAsset, 'uri'> | undefined): Promise<void> {
    if (!asset || Platform.OS === 'web') return;
    await pickerLeases.afterUploads(asset.uri, async () => {
        try {
            const { File, Paths } = await import('expo-file-system');
            const uri = ownedPickerCacheFile(Paths.cache.uri, asset.uri);
            if (!uri) return; // Never touch the gallery URI or another cache file.
            const file = new File(uri);
            if (file.exists) file.delete();
        } catch { /* Do not log paths/medical content, or turn a successful upload into a failure. */ }
    });
}

export async function pickPrescriptionAsset(): Promise<PrescriptionAsset | null> {
    // The system image picker needs no blanket gallery permission; callers invoke it
    // directly from a user gesture on web. Only the chosen image is accessed.
    const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        allowsMultipleSelection: false,
        exif: false,
        base64: false,
        quality: 1,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (result.canceled) return null;
    const asset = result.assets[0];
    const mime = asset.file?.type || asset.mimeType;
    if (!mime || !PRESCRIPTION_MIME_TYPES.includes(mime as PrescriptionMimeType)) {
        await releasePrescriptionPickerCache(asset);
        throw new PrescriptionPickerError('اختاري صورة بصيغة JPG أو PNG أو WebP');
    }
    if ((asset.file?.size ?? asset.fileSize ?? 0) > MAX_PRESCRIPTION_BYTES) {
        await releasePrescriptionPickerCache(asset);
        throw new PrescriptionPickerError('حجم الصورة الأقصى 10 ميغابايت');
    }
    if (Platform.OS === 'web' && !asset.file) throw new PrescriptionPickerError('تعذر فتح الصورة المختارة');
    const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice(6);
    // Do not transmit a device filename that may contain personal information.
    return { uri: asset.uri, mimeType: mime as PrescriptionMimeType, name: `prescription.${extension}`, webFile: asset.file };
}

async function formFor(asset: PrescriptionAsset) {
    if (Platform.OS === 'web') return prescriptionMultipart(asset);
    const { File } = await import('expo-file-system');
    return prescriptionMultipart(asset, File);
}

export async function getPrescription(orderId: string): Promise<Prescription | null> {
    try { return await apiRequest<Prescription>(`/orders/${encodeURIComponent(orderId)}/prescription`); }
    catch (error) {
        if (typeof error === 'object' && error && 'status' in error && error.status === 404) return null;
        throw error;
    }
}

export function uploadPrescriptionForOrder(orderId: string, asset: PrescriptionAsset) {
    // The server compares bytes and returns the original version for an exact retry.
    return pickerLeases.duringUpload(asset.uri, async () => apiRequest<Prescription>(`/orders/${encodeURIComponent(orderId)}/prescription`, { method: 'POST', body: await formFor(asset) }));
}

export function reuploadPrescription(prescriptionId: string, asset: PrescriptionAsset) {
    return pickerLeases.duringUpload(asset.uri, async () => apiRequest<Prescription>(`/prescriptions/${encodeURIComponent(prescriptionId)}/reupload`, { method: 'POST', body: await formFor(asset) }));
}

export function reviewPrescription(prescriptionId: string, version: number, decision: 'ACCEPT' | 'REUPLOAD', rejectionReason?: string) {
    return apiRequest(`/prescriptions/${encodeURIComponent(prescriptionId)}/review`, {
        method: 'POST', body: JSON.stringify({ version, decision, ...(rejectionReason ? { rejectionReason } : {}) }),
    });
}

export async function privateImageSource(signedUrl: string, signal?: AbortSignal): Promise<{ uri: string; headers?: Record<string, string>; release?: () => void }> {
    // Never forward the bearer token to a server-supplied host. Reconstruct the
    // endpoint from the trusted app API base and only the opaque signed token.
    const candidate = new URL(signedUrl);
    const token = candidate.searchParams.get('token');
    if (candidate.pathname !== '/api/v1/prescriptions/file' || !token) throw new Error('Invalid prescription file URL');
    const uri = `${API_BASE_URL}/prescriptions/file?token=${encodeURIComponent(token)}`;
    const sessionToken = await getAuthToken();
    if (!sessionToken) throw new Error('Authentication required');
    const headers = { Authorization: `Bearer ${sessionToken}` };
    if (Platform.OS !== 'web') return { uri, headers };
    const response = await fetch(uri, { headers, cache: 'no-store', signal, redirect: 'error' });
    if (!response.ok) throw new Error('تعذر عرض الوصفة');
    const imageUri = URL.createObjectURL(await response.blob());
    return { uri: imageUri, release: () => URL.revokeObjectURL(imageUri) };
}
