import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import {
    KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ThemedText } from '@/components/themed-text'
import { ThemedView } from '@/components/themed-view'
import { getConsultation, listConsultationMessages, sendConsultationMessage, changeConsultationState, consultationStatusLabels, type ConsultationDetails, type ConsultationMessage } from '@/services/consultations'

export default function ConsultationChatScreen() {
    const params = useLocalSearchParams<{ id?: string }>()
    const id = typeof params.id === 'string' ? params.id : ''
    const [message, setMessage] = useState('')
    const [detail, setDetail] = useState<ConsultationDetails | null>(null)
    const [messages, setMessages] = useState<ConsultationMessage[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')
    const [actionError, setActionError] = useState('')
    const [busy, setBusy] = useState(false)
    const [confirmation, setConfirmation] = useState<'complete' | 'cancel' | null>(null)
    const active = useRef(false)
    const mutating = useRef(false)
    const version = useRef(0)
    const refresh = useCallback(async (signal?: AbortSignal) => {
        const generation = ++version.current
        if (!id) { setLoading(false); setError('تعذر فتح الاستشارة بدون معرف الطلب'); return }
        try {
            const [nextDetail, nextMessages] = await Promise.all([getConsultation(id, signal), listConsultationMessages(id, signal)])
            if (active.current && !signal?.aborted && generation === version.current) {
                setDetail(nextDetail); setMessages(nextMessages); setError('')
            }
        } catch {
            // Never retain clinical content after an authorization/network failure.
            if (active.current && !signal?.aborted && generation === version.current) {
                setDetail(null); setMessages([]); setError('تعذر فتح الاستشارة تحقق من الاتصال وصلاحية الجلسة')
            }
        } finally {
            if (active.current && !signal?.aborted && generation === version.current) setLoading(false)
        }
    }, [id])
    useFocusEffect(useCallback(() => {
        const controller = new AbortController()
        active.current = true
        setLoading(true); setDetail(null); setMessages([]); setMessage(''); setError(''); setActionError(''); setConfirmation(null); setBusy(false)
        void refresh(controller.signal)
        const timer = setInterval(() => { if (!mutating.current) void refresh(controller.signal) }, 10000)
        return () => { active.current = false; version.current++; controller.abort(); clearInterval(timer); setDetail(null); setMessages([]); setMessage('') }
    }, [refresh]))
    const handleSend = async () => {
        const content = message.trim()
        if (!content || content.length > 5000 || mutating.current || !detail) return
        mutating.current = true; version.current++; setBusy(true); setActionError('')
        try {
            await sendConsultationMessage(id, content)
            if (active.current) { setMessage(''); await refresh() }
        } catch { if (active.current) { setActionError('تعذر تأكيد إرسال الرسالة تحقق من المحادثة قبل إعادة الإرسال'); await refresh() } }
        finally { mutating.current = false; if (active.current) setBusy(false) }
    }
    const handleAction = async (action: 'start' | 'wait-for-customer' | 'complete' | 'cancel') => {
        if (mutating.current || !detail) return
        const description = { start: 'بدء الاستشارة', 'wait-for-customer': 'انتظار رد العميل', complete: 'إنهاء الاستشارة', cancel: 'إلغاء الاستشارة' }[action]
        mutating.current = true; version.current++; setBusy(true); setActionError('')
        try { await changeConsultationState(id, action); if (active.current) await refresh() }
        catch { if (active.current) { setActionError(`تعذر ${description} تحقق من الحالة الحالية`); await refresh() } }
        finally { mutating.current = false; if (active.current) setBusy(false) }
    }
    const pharmacist = detail?.viewerRole === 'PHARMACIST'
    const writable = !!detail && ['IN_PROGRESS', 'WAITING_FOR_CUSTOMER'].includes(detail.status)
    const actions: { label: string; action: 'start' | 'wait-for-customer' | 'complete' | 'cancel' }[] = []
    if (pharmacist && detail?.status === 'ASSIGNED') actions.push({ label: 'بدء الاستشارة', action: 'start' })
    if (pharmacist && detail?.status === 'IN_PROGRESS') actions.push({ label: 'انتظار رد العميل', action: 'wait-for-customer' }, { label: 'إنهاء الاستشارة', action: 'complete' })
    if (!pharmacist && detail && ['REQUESTED', 'ASSIGNED'].includes(detail.status)) actions.push({ label: 'إلغاء الاستشارة', action: 'cancel' })
    return (
        <ThemedView style={styles.container}>
            <SafeAreaView style={styles.safeArea}>
                <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={10}>
                    <View style={styles.header}>
                        <Pressable onPress={() => router.back()} hitSlop={8} style={styles.backButton}><ThemedText style={styles.backText}>→</ThemedText></Pressable>
                        <View style={styles.headerInfo}>
                            <ThemedText style={styles.eyebrow}>استشارة صيدلانية</ThemedText>
                            <ThemedText style={styles.title}>{pharmacist ? detail?.customer.name || 'العميل' : detail?.pharmacist?.name || 'استشارة صيدلانية'}</ThemedText>
                            {detail && <ThemedText style={styles.onlineText}>{consultationStatusLabels[detail.status]}</ThemedText>}
                        </View>
                    </View>
                    <View style={styles.privateNotice}><ThemedText style={styles.privateText}>محتوى الاستشارة خاص بالمشاركين المخولين</ThemedText></View>
                    {loading && <ThemedText style={styles.privateText}>جارٍ تحميل الاستشارة</ThemedText>}
                    {error ? <Pressable onPress={() => { setLoading(true); void refresh() }} style={styles.privateNotice}><ThemedText accessibilityRole="alert" style={{ color: '#A94040', textAlign: 'center' }}>{error} · إعادة المحاولة</ThemedText></Pressable> : null}
                    {actionError ? <ThemedText accessibilityRole="alert" style={{ color: '#A94040', textAlign: 'center', margin: 8 }}>{actionError}</ThemedText> : null}
                    <ScrollView style={styles.messages} contentContainerStyle={styles.messagesContent} keyboardShouldPersistTaps="handled">
                        {detail && <View style={styles.privateNotice}>
                            <ThemedText style={styles.privateText}>الأعراض: {detail.symptoms}</ThemedText>
                            <ThemedText style={styles.privateText}>المدة: {detail.duration} · العمر: {detail.age}</ThemedText>
                            {detail.currentMedications ? <ThemedText style={styles.privateText}>الأدوية: {detail.currentMedications}</ThemedText> : null}
                            {detail.allergies ? <ThemedText style={styles.privateText}>الحساسية: {detail.allergies}</ThemedText> : null}
                            {detail.additionalDetails ? <ThemedText style={styles.privateText}>تفاصيل: {detail.additionalDetails}</ThemedText> : null}
                        </View>}
                        {detail && messages.length === 0 && <ThemedText style={[styles.privateText, { margin: 12 }]}>لا توجد رسائل بعد</ThemedText>}
                        {detail && messages.map(item => {
                            const own = item.sender.role === detail.viewerRole
                            return <View key={item.id} style={[styles.messageRow, own ? styles.customerRow : styles.pharmacistRow]}>
                                <View style={[styles.messageBubble, own ? styles.customerBubble : styles.pharmacistBubble]}>
                                    <ThemedText style={[styles.messageText, own ? styles.customerMessageText : styles.pharmacistMessageText]}>{item.content}</ThemedText>
                                </View>
                            </View>
                        })}
                    </ScrollView>
                    {!!actions.length && <View style={{ flexDirection: 'row-reverse', flexWrap: 'wrap', paddingHorizontal: 16, gap: 8 }}>
                        {actions.map(action => <Pressable key={action.action} disabled={busy} onPress={() => { if (action.action === 'complete' || action.action === 'cancel') setConfirmation(action.action); else void handleAction(action.action) }} style={{ backgroundColor: '#D7F3F7', padding: 10, borderRadius: 12, opacity: busy ? 0.6 : 1 }}><ThemedText style={{ color: '#487982', fontWeight: '700' }}>{action.label}</ThemedText></Pressable>)}
                    </View>}
                    {confirmation && <View style={styles.privateNotice}>
                        <ThemedText style={styles.privateText}>{confirmation === 'complete' ? 'هل تريد إنهاء الاستشارة نهائياً' : 'هل تريد إلغاء هذه الاستشارة'}</ThemedText>
                        <View style={{ flexDirection: 'row-reverse', justifyContent: 'center', gap: 12, marginTop: 8 }}>
                            <Pressable disabled={busy} onPress={() => { const action = confirmation; setConfirmation(null); void handleAction(action) }}><ThemedText style={{ color: '#A94040', fontWeight: '700' }}>{confirmation === 'complete' ? 'تأكيد الإنهاء' : 'تأكيد الإلغاء'}</ThemedText></Pressable>
                            <Pressable onPress={() => setConfirmation(null)}><ThemedText style={styles.privateText}>تراجع</ThemedText></Pressable>
                        </View>
                    </View>}
                    {writable ? <View style={styles.inputArea}>
                        <TextInput value={message} onChangeText={setMessage} placeholder="اكتب رسالتك" placeholderTextColor="#A5C2C8" textAlign="right" multiline maxLength={5000} editable={!busy} style={styles.input} />
                        <Pressable onPress={() => void handleSend()} disabled={busy || !message.trim()} hitSlop={8} style={[styles.sendButton, (busy || !message.trim()) && { opacity: 0.5 }]}><ThemedText style={styles.sendIcon}>←</ThemedText></Pressable>
                    </View> : detail ? <ThemedText style={[styles.privateText, { padding: 12 }]}>{['REQUESTED','ASSIGNED'].includes(detail.status) ? 'تتاح المحادثة عندما يبدأ الصيدلي الاستشارة' : 'هذه الاستشارة للقراءة فقط'}</ThemedText> : null}
                </KeyboardAvoidingView>
            </SafeAreaView>
        </ThemedView>
    )
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: '#F1FBFD',
    },

    safeArea: {
        flex: 1,
    },

    keyboard: {
        flex: 1,
    },

    header: {
        minHeight: 78,
        paddingHorizontal: 20,
        paddingVertical: 12,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        borderBottomWidth: 1,
        borderBottomColor: '#D7F3F7',
        backgroundColor: '#FFFFFF',
    },

    backButton: {
        width: 44,
        height: 44,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
    },

    backText: {
        fontSize: 24,
        color: '#45B8CC',
    },

    headerInfo: {
        flex: 1,
        marginRight: 12,
        alignItems: 'flex-end',
    },

    eyebrow: {
        fontSize: 11,
        color: '#78AEB8',
        textAlign: 'right',
    },

    title: {
        marginTop: 2,
        fontSize: 17,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'right',
    },

    onlineRow: {
        marginTop: 3,
        flexDirection: 'row-reverse',
        alignItems: 'center',
    },

    onlineDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        marginLeft: 5,
        backgroundColor: '#45B8CC',
    },

    onlineText: {
        fontSize: 10,
        color: '#78AEB8',
    },

    privateNotice: {
        marginHorizontal: 20,
        marginTop: 12,
        paddingVertical: 9,
        paddingHorizontal: 14,
        borderRadius: 14,
        alignItems: 'center',
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#D7F3F7',
    },

    privateText: {
        fontSize: 11,
        color: '#78AEB8',
        textAlign: 'center',
    },

    messages: {
        flex: 1,
    },

    messagesContent: {
        paddingHorizontal: 20,
        paddingTop: 20,
        paddingBottom: 15,
    },

    messageRow: {
        width: '100%',
        marginBottom: 14,
    },

    customerRow: {
        alignItems: 'flex-start',
    },

    pharmacistRow: {
        alignItems: 'flex-end',
    },

    messageBubble: {
        maxWidth: '82%',
        paddingHorizontal: 15,
        paddingVertical: 12,
        borderRadius: 19,
    },

    pharmacistBubble: {
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: '#D7F3F7',
        borderTopRightRadius: 5,
    },

    customerBubble: {
        backgroundColor: '#45B8CC',
        borderTopLeftRadius: 5,
    },

    messageText: {
        fontSize: 13,
        lineHeight: 21,
        textAlign: 'right',
    },

    pharmacistMessageText: {
        color: '#6899A3',
    },

    customerMessageText: {
        color: '#FFFFFF',
    },

    inputArea: {
        paddingHorizontal: 16,
        paddingTop: 10,
        paddingBottom: 10,
        flexDirection: 'row-reverse',
        alignItems: 'flex-end',
        backgroundColor: '#FFFFFF',
        borderTopWidth: 1,
        borderTopColor: '#D7F3F7',
    },

    input: {
        flex: 1,
        minHeight: 48,
        maxHeight: 110,
        paddingHorizontal: 15,
        paddingVertical: 12,
        borderRadius: 17,
        backgroundColor: '#F1FBFD',
        borderWidth: 1,
        borderColor: '#CDEDF2',
        color: '#5F929C',
        fontSize: 14,
    },

    sendButton: {
        width: 48,
        height: 48,
        marginRight: 8,
        borderRadius: 17,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#45B8CC',
    },

    sendIcon: {
        color: '#FFFFFF',
        fontSize: 23,
        fontWeight: '800',
    },

    pressed: {
        opacity: 0.78,
        transform: [
            {
                scale: 0.96,
            },
        ],
    },
})