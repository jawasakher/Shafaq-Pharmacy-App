import { OrderDraftProvider } from '@/lib/order-draft';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, I18nManager, Platform, Pressable, Text, View, useColorScheme } from 'react-native';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { subscribeSession, verifyServerSession, type AuthUser } from '@/lib/auth';
import { APP_ENVIRONMENT } from '@/services/api';
import { promptUpdateIfAvailable } from '@/lib/updater';
import { registerForPushNotificationsAsync } from '@/lib/notifications';

import {
    useFonts,
    Tajawal_400Regular,
    Tajawal_500Medium,
    Tajawal_700Bold,
    Tajawal_900Black,
} from '@expo-google-fonts/tajawal';

import * as Updates from 'expo-updates';

// Force RTL layout on first launch
if (!I18nManager.isRTL) {
    I18nManager.allowRTL(true);
    I18nManager.forceRTL(true);
    if (Platform.OS !== 'web' && Updates.isEnabled && APP_ENVIRONMENT === 'production') {
        void Updates.reloadAsync().catch(() => {});
    }
}

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
    const colorScheme = useColorScheme();
    const segments = useSegments();
    const [sessionUser, setSessionUser] = useState<AuthUser | null>(null);
    const [sessionReady, setSessionReady] = useState(false);
    const [sessionOffline, setSessionOffline] = useState(false);
    const sessionGeneration = useRef(0);
    const refreshSession = useCallback(async (retryNotifications = false) => {
        const generation = sessionGeneration.current;
        try {
            const result = await verifyServerSession();
            if(retryNotifications && result.valid && result.user && APP_ENVIRONMENT === 'production' && Platform.OS !== 'web') void registerForPushNotificationsAsync();
            if (generation !== sessionGeneration.current) return;
            setSessionUser(result.valid ? result.user ?? null : null);
            setSessionOffline(Boolean(result.offline));
        } catch {
            if (generation === sessionGeneration.current) { setSessionUser(null); setSessionOffline(true); }
        } finally { setSessionReady(true); }
    }, []);
    const notificationListener = useRef<Notifications.Subscription | null>(null);
    const responseListener = useRef<Notifications.Subscription | null>(null);

    const [fontsLoaded, fontError] = useFonts({
        Tajawal_400Regular,
        Tajawal_500Medium,
        Tajawal_700Bold,
        Tajawal_900Black,
    });

    useEffect(() => {
        const unsubscribe = subscribeSession(({user,reason}) => {
            sessionGeneration.current++;
            setSessionUser(user); setSessionOffline(false);
            if (reason === 'expired') Alert.alert('انتهت الجلسة', 'يرجى تسجيل الدخول مجدداً');
        });
        void Promise.resolve().then(()=>refreshSession());
        const state = AppState.addEventListener('change', (next) => {
            if (next === 'active') void refreshSession(true);
        });
        return () => { unsubscribe(); state.remove(); };
    }, [refreshSession]);

    useEffect(() => {
        if (!sessionReady || !sessionUser || segments[0] === '(admin)' || segments[0] === '(delivery)' || segments[0] === '(pharmacist)' || segments[0] === '(tabs)') return;
        if (segments.length > 0 && segments[0] !== 'auth' && segments[0] !== 'index') return;
        if (sessionUser.role === 'ADMIN') router.replace('/(admin)' as any);
        else if (sessionUser.role === 'DRIVER') router.replace('/(delivery)/' as any);
        else if (sessionUser.role === 'OWNER' || sessionUser.role === 'PHARMACIST') router.replace('/(pharmacist)/' as any);
        else if (sessionUser.role === 'CUSTOMER') router.replace('/(tabs)');
    }, [sessionReady, sessionUser, segments]);

    useEffect(() => {
        if (!sessionUser || APP_ENVIRONMENT !== 'production' || Platform.OS === 'web') return;
        void promptUpdateIfAvailable();
        void registerForPushNotificationsAsync();
        notificationListener.current = Notifications.addNotificationReceivedListener(() => {});
        responseListener.current = Notifications.addNotificationResponseReceivedListener(response => {
            const data = response.notification.request.content.data;
            if (data?.type === 'update_available' || data?.type === 'APP_UPDATE') router.push('/update' as any);
        });
        return () => { notificationListener.current?.remove(); responseListener.current?.remove(); };
    }, [sessionUser?.id]);

    useEffect(() => {
        if ((fontsLoaded || fontError) && sessionReady) SplashScreen.hideAsync().catch(() => {});
    }, [fontsLoaded, fontError, sessionReady]);

    if ((!fontsLoaded && !fontError) || !sessionReady) {
        return null;
    }

    return (
        <ThemeProvider
            value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}
        >
            <AnimatedSplashOverlay />

            {sessionOffline && <View style={{backgroundColor:'#FFF2CF',padding:12}}><Pressable onPress={()=>void refreshSession(true)}><Text style={{textAlign:'center'}}>تعذر التحقق من الجلسة تحقق من الاتصال واضغط لإعادة المحاولة</Text></Pressable></View>}
            <OrderDraftProvider key={sessionUser?.id ?? 'signed-out'} userId={sessionUser?.role === 'CUSTOMER' ? sessionUser.id : undefined}>
                <Stack screenOptions={{ headerShown: false }}>
                    <Stack.Screen name="index" />
                    <Stack.Screen name="auth/login" />
                    <Stack.Screen name="update" />
                    <Stack.Protected guard={sessionUser?.role === 'CUSTOMER'}>
                        {['(tabs)', 'medicine-request','prescription','delivery-location','pharmacies','pharmacy-details','order-review','order-confirmation','order-tracking','consultation-form','addresses','add-address','personal-data','privacy-security','notifications','help-support','explore'].map(name => <Stack.Screen key={name} name={name} />)}
                    </Stack.Protected>
                    <Stack.Protected guard={sessionUser?.role === 'CUSTOMER' || sessionUser?.role === 'PHARMACIST'}>
                        <Stack.Screen name="consultation-chat" />
                    </Stack.Protected>
                    <Stack.Protected guard={sessionUser?.role === 'OWNER' || sessionUser?.role === 'PHARMACIST'}>
                        <Stack.Screen name="(pharmacist)" />
                    </Stack.Protected>
                    <Stack.Protected guard={sessionUser?.role === 'DRIVER'}>
                        <Stack.Screen name="(delivery)" />
                    </Stack.Protected>
                    <Stack.Protected guard={sessionUser?.role === 'ADMIN'}>
                        <Stack.Screen name="(admin)" />
                    </Stack.Protected>
                </Stack>
            </OrderDraftProvider>
        </ThemeProvider>
    );
}
