import { OrderDraftProvider } from '@/lib/order-draft';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as Notifications from 'expo-notifications';
import { useEffect, useRef } from 'react';
import { I18nManager, Platform, useColorScheme } from 'react-native';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { verifyServerSession } from '@/lib/auth';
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
    if (Platform.OS !== 'web' && Updates.isEnabled) {
        void Updates.reloadAsync().catch(() => {});
    }
}

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
    const colorScheme = useColorScheme();
    const notificationListener = useRef<Notifications.Subscription | null>(null);
    const responseListener = useRef<Notifications.Subscription | null>(null);

    const [fontsLoaded, fontError] = useFonts({
        Tajawal_400Regular,
        Tajawal_500Medium,
        Tajawal_700Bold,
        Tajawal_900Black,
    });

    useEffect(() => {
        async function prepare() {
            try {
                await verifyServerSession();
                if (Platform.OS !== 'web') void promptUpdateIfAvailable();
                await registerForPushNotificationsAsync();
            } catch {
                // Ignore initial verification errors
            }
        }
        prepare();

        notificationListener.current = Notifications.addNotificationReceivedListener(notification => {
            // Handle foreground notification if needed
        });

        responseListener.current = Notifications.addNotificationResponseReceivedListener(response => {
            const data = response.notification.request.content.data;
            if (data?.type === 'update_available' || data?.type === 'APP_UPDATE') {
                router.push('/update' as any);
            }
        });

        return () => {
            if (notificationListener.current) {
                notificationListener.current.remove();
            }
            if (responseListener.current) {
                responseListener.current.remove();
            }
        };
    }, []);

    useEffect(() => {
        if (fontsLoaded || fontError) {
            // Ensure splash screen is hidden when fonts are loaded or if there's an error
            SplashScreen.hideAsync().catch(() => {});
        }
    }, [fontsLoaded, fontError]);

    if (!fontsLoaded && !fontError) {
        return null;
    }

    return (
        <ThemeProvider
            value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}
        >
            <AnimatedSplashOverlay />

            <OrderDraftProvider>
                <Stack screenOptions={{ headerShown: false }}>
                    <Stack.Screen name="index" />
                    <Stack.Screen name="auth/login" />
                    <Stack.Screen name="(tabs)" />
                    <Stack.Screen name="(pharmacist)" />
                    <Stack.Screen name="(delivery)" />
                    <Stack.Screen name="medicine-request" />
                    <Stack.Screen name="prescription" />
                    <Stack.Screen name="delivery-location" />
                    <Stack.Screen name="update" />
                </Stack>
            </OrderDraftProvider>
        </ThemeProvider>
    );
}
