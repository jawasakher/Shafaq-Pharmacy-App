import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { apiRequest } from '@/services/api-client';
import { APP_ENVIRONMENT } from '@/services/api';
import { getAuthToken } from './auth';
import { readAccountRecord, writeAccountRecord } from './account-storage';

export type PrivacyPreferences = { location: boolean; notifications: boolean; unsubscribePending?: boolean };
const localPreferences = async () => await readAccountRecord<PrivacyPreferences>('privacy') ?? {location:false,notifications:false};

Notifications.setNotificationHandler({
  handleNotification: async () => {
    const prefs = await localPreferences().catch(() => null);
    const allow = APP_ENVIRONMENT === 'production' && Boolean(prefs?.notifications) && !prefs?.unsubscribePending;
    return {shouldShowAlert:allow,shouldPlaySound:allow,shouldSetBadge:false,shouldShowBanner:allow,shouldShowList:allow};
  },
});

async function sendPreference(enabled: boolean) {
  const res = await apiRequest<{success:boolean;data:{enabled:boolean}}>('/devices/notification-preference', {method:'PATCH', body:JSON.stringify({enabled})});
  if (!res.success || res.data.enabled !== enabled) throw new Error('تعذر تأكيد تفضيل الإشعارات');
  return res.data.enabled;
}

/** A pending unsubscribe is retried before any new registration. */
export async function syncNotificationPreference(): Promise<boolean> {
  if (!(await getAuthToken())) return false;
  const stored = await localPreferences();
  if (stored.unsubscribePending) {
    await sendPreference(false);
    await writeAccountRecord('privacy', {...stored,notifications:false,unsubscribePending:false});
    return false;
  }
  const res = await apiRequest<{success:boolean;data:{enabled:boolean}}>('/devices/notification-preference');
  if (!res.success || typeof res.data.enabled !== 'boolean') throw new Error('تعذر تحميل تفضيلات الإشعارات');
  await writeAccountRecord('privacy', {...stored,notifications:res.data.enabled,unsubscribePending:false});
  return res.data.enabled;
}

export async function setNotificationPreference(enabled: boolean) {
  const stored = await localPreferences();
  if (!enabled) {
    // Stop presenting/registering notifications immediately and remember that
    // remote withdrawal is unconfirmed until the server actually revokes it.
    await writeAccountRecord('privacy', {...stored,notifications:false,unsubscribePending:true});
  }
  await sendPreference(enabled);
  await writeAccountRecord('privacy', {...stored,notifications:enabled,unsubscribePending:false});
}

export async function registerForPushNotificationsAsync(): Promise<'registered'|'disabled'|'test_disabled'|'permission_denied'|'device_unavailable'|'error'> {
  try {
    if (!(await syncNotificationPreference())) return 'disabled';
    // Verification environments persist preferences on their isolated API but never call Expo's push service.
    if (APP_ENVIRONMENT !== 'production' || Platform.OS === 'web') return 'test_disabled';
    if (!Device.isDevice) return 'device_unavailable';
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('app_updates', {name:'تحديثات التطبيق',importance:Notifications.AndroidImportance.MAX,vibrationPattern:[0,250,250,250],lightColor:'#19A9CC'});
    }
    let {status} = await Notifications.getPermissionsAsync();
    if (status !== 'granted') ({status}=await Notifications.requestPermissionsAsync());
    if (status !== 'granted') return 'permission_denied';
    const projectId = Constants.expoConfig?.extra?.eas?.projectId || Constants.easConfig?.projectId;
    if (!projectId) return 'error';
    const token = (await Notifications.getExpoPushTokenAsync({projectId})).data;
    const result = await apiRequest<{success:boolean;data:{registered:boolean}}>('/devices/push-token',{method:'POST',body:JSON.stringify({token,platform:Platform.OS})});
    return result.success && result.data.registered ? 'registered' : 'error';
  } catch { return 'error'; }
}
