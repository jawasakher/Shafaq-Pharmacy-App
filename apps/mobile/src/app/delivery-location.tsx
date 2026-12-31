
import { router } from 'expo-router';
import * as Location from 'expo-location';
import { useState } from 'react';
import { Alert, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { readAccountRecord, writeAccountRecord } from '@/lib/account-storage';
import { useOrderDraft } from '@/lib/order-draft';
import type { PrivacyPreferences } from '@/lib/notifications';

export default function DeliveryLocationScreen() {
    const [loading, setLoading] = useState(false);
    const [manual, setManual] = useState(false);
    const [latitudeText, setLatitudeText] = useState('');
    const [longitudeText, setLongitudeText] = useState('');
    const draft = useOrderDraft();
    const proceed = (latitude:string, longitude:string) => {
        if (draft.isRestoring) return;
        if (!latitude.trim() || !longitude.trim() || !Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude)) || Math.abs(Number(latitude)) > 90 || Math.abs(Number(longitude)) > 180) {
            Alert.alert('موقع غير صالح', 'أدخلي إحداثيات موقع التسليم الفعلية'); return;
        }
        // Do not put private location coordinates in browser history or route URLs.
        draft.setLocation({latitude: latitude.trim(), longitude: longitude.trim()});
        router.push('/pharmacies');
    };
    const handleContinue = async () => {
        if (loading) return;
        setLoading(true);
        try {
            const saved = await readAccountRecord<PrivacyPreferences>('privacy');
            if (saved && !saved.location) {
                Alert.alert('مشاركة الموقع متوقفة', 'يمكنك تفعيلها من إعدادات الخصوصية أو إدخال إحداثيات موقع التسليم يدوياً'); setManual(true);
                return;
            }
            const { status } = await Location.requestForegroundPermissionsAsync();

            if (status !== 'granted') {
                Alert.alert('إذن الموقع غير متاح', 'يمكنك إدخال إحداثيات موقع التسليم الفعلية يدوياً'); setManual(true);
                return;
            }

            await writeAccountRecord('privacy', {...saved,location:true, notifications:Boolean(saved?.notifications)});
            const location = await Location.getCurrentPositionAsync({
                accuracy: Location.Accuracy.High,
            });

            const { latitude, longitude } = location.coords;

            proceed(latitude.toString(), longitude.toString());
        } catch {
            Alert.alert('تعذر تحديد الموقع', 'تحقق من إعدادات الموقع أو أدخل الإحداثيات يدوياً'); setManual(true);
        } finally { setLoading(false); }
    };

    return (
        <ThemedView style={styles.container}>
            <SafeAreaView style={styles.safeArea}>
                <View style={styles.content}>

                    <View style={styles.header}>
                        <ThemedText style={styles.eyebrow}>
                            الخطوة التالية
                        </ThemedText>

                        <ThemedText style={styles.title}>
                            أين تريد استلام طلبك؟
                        </ThemedText>

                        <ThemedText style={styles.subtitle}>
                            سنستخدم موقعك الحالي لتحديد الصيدليات المتاحة للتوصيل إليك
                        </ThemedText>
                    </View>

                    <View style={styles.locationCard}>
                        <View style={styles.icon}>
                            <ThemedText style={styles.iconText}>
                                ⌖
                            </ThemedText>
                        </View>

                        <ThemedText style={styles.cardTitle}>
                            استخدام موقعي الحالي
                        </ThemedText>

                        <ThemedText style={styles.cardText}>
                            سيتم تحديد موقعك تلقائيًا عند المتابعة
                        </ThemedText>
                    </View>

                    <Pressable
                        onPress={handleContinue}
                        disabled={loading}
                        hitSlop={8}
                        style={({ pressed }) => [
                            styles.button,
                            pressed && styles.pressed,
                        ]}
                    >
                        <ThemedText style={styles.buttonText}>
                            {loading ? 'جار تحديد الموقع' : 'تحديد الموقع والمتابعة'}
                        </ThemedText>

                        <ThemedText style={styles.arrow}>
                            ←
                        </ThemedText>
                    </Pressable>
                    <Pressable onPress={() => setManual(!manual)} disabled={loading} style={{padding:18}}><ThemedText style={{textAlign:'center',color:'#16485C'}}>إدخال الموقع يدوياً</ThemedText></Pressable>
                    {manual && <View style={{gap:10}}><ThemedText>انسخي إحداثيات موقع التسليم من الخريطة واكتبي العنوان في مرحلة المراجعة</ThemedText><TextInput value={latitudeText} onChangeText={setLatitudeText} placeholder="خط العرض" style={{borderWidth:1,borderColor:'#9DDFE9',padding:12,borderRadius:12}}/><TextInput value={longitudeText} onChangeText={setLongitudeText} placeholder="خط الطول" style={{borderWidth:1,borderColor:'#9DDFE9',padding:12,borderRadius:12}}/><Pressable style={styles.button} onPress={() => proceed(latitudeText,longitudeText)}><ThemedText style={styles.buttonText}>متابعة الموقع المحدد</ThemedText></Pressable></View>}

                </View>
            </SafeAreaView>
        </ThemedView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: '#F1FBFD',
    },

    safeArea: {
        flex: 1,
    },

    content: {
        flex: 1,
        paddingHorizontal: 20,
        paddingTop: 30,
    },

    header: {
        alignItems: 'flex-end',
    },

    eyebrow: {
        fontSize: 13,
        color: '#78AEB8',
        textAlign: 'right',
        marginBottom: 8,
    },

    title: {
        fontSize: 27,
        lineHeight: 36,
        fontWeight: '800',
        color: '#5F929C',
        textAlign: 'right',
    },

    subtitle: {
        marginTop: 10,
        fontSize: 14,
        lineHeight: 23,
        color: '#83AAB2',
        textAlign: 'right',
    },

    locationCard: {
        marginTop: 30,
        padding: 24,
        borderRadius: 26,
        alignItems: 'center',
        backgroundColor: '#E9F9FC',
        borderWidth: 1,
        borderColor: '#BDE8EF',
    },

    icon: {
        width: 72,
        height: 72,
        borderRadius: 24,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#D7F3F7',
        borderWidth: 1,
        borderColor: '#9DDFE9',
        marginBottom: 18,
    },

    iconText: {
        fontSize: 38,
        color: '#45B8CC',
    },

    cardTitle: {
        fontSize: 18,
        fontWeight: '800',
        color: '#6899A3',
        textAlign: 'center',
    },

    cardText: {
        marginTop: 8,
        fontSize: 13,
        lineHeight: 21,
        color: '#83AAB2',
        textAlign: 'center',
    },

    button: {
        minHeight: 58,
        marginTop: 24,
        borderRadius: 19,
        paddingHorizontal: 18,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'space-between',
        backgroundColor: '#45B8CC',
        borderWidth: 1,
        borderColor: '#63C7D6',
    },

    buttonText: {
        color: '#FFFFFF',
        fontSize: 16,
        fontWeight: '800',
    },

    arrow: {
        color: '#FFFFFF',
        fontSize: 23,
    },

    pressed: {
        opacity: 0.78,
        transform: [
            {
                scale: 0.985,
            },
        ],
    },
});