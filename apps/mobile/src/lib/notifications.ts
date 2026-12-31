import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { apiRequest } from '@/services/api-client';
import { APP_ENVIRONMENT } from '@/services/api';
import { getAuthToken, getCurrentUser } from './auth';
import { readAccountRecord, writeAccountRecord } from './account-storage';

export type PrivacyPreferences = { location: boolean; notifications: boolean; unsubscribePending?: boolean };
const localPreferences = async (id?:string) => await readAccountRecord<PrivacyPreferences>('privacy',id) ?? {location:false,notifications:false};
type Subject = {id:string; token:string};
let preferenceQueue: Promise<unknown> = Promise.resolve();
async function subject(): Promise<Subject | null> {
  const token=await getAuthToken();const user=await getCurrentUser();
  return token && user && await getAuthToken()===token ? {id:user.id,token} : null;
}
async function assertSubject(actor:Subject) {
  if ((await getCurrentUser())?.id!==actor.id || await getAuthToken()!==actor.token) throw new Error('تغيرت جلسة المستخدم');
}
function serialize<T>(work:()=>Promise<T>):Promise<T> {
  const task=preferenceQueue.then(work,work);preferenceQueue=task.catch(()=>undefined);return task;
}

Notifications.setNotificationHandler({
  handleNotification: async () => {
    const prefs = await localPreferences().catch(() => null);
    const allow = APP_ENVIRONMENT === 'production' && Boolean(prefs?.notifications) && !prefs?.unsubscribePending;
    return {shouldShowAlert:allow,shouldPlaySound:allow,shouldSetBadge:false,shouldShowBanner:allow,shouldShowList:allow};
  },
});

async function sendPreference(actor:Subject, enabled: boolean) {
  await assertSubject(actor);
  const res = await apiRequest<{success:boolean;data:{enabled:boolean}}>('/devices/notification-preference', {method:'PATCH', token:actor.token,body:JSON.stringify({enabled})});
  if (!res.success || res.data.enabled !== enabled) throw new Error('تعذر تأكيد تفضيل الإشعارات');
  return res.data.enabled;
}

/** A pending unsubscribe is retried before any new registration. */
export async function syncNotificationPreference(): Promise<boolean> {
  const actor=await subject();if(!actor)return false;
  return serialize(async()=>{
    await assertSubject(actor);const stored=await localPreferences(actor.id);
    if(stored.unsubscribePending){
      await sendPreference(actor,false);await assertSubject(actor);
      await writeAccountRecord('privacy',{...stored,notifications:false,unsubscribePending:false},actor.id);return false;
    }
    const res=await apiRequest<{success:boolean;data:{enabled:boolean}}>('/devices/notification-preference',{token:actor.token});
    if(!res.success||typeof res.data.enabled!=='boolean')throw new Error('تعذر تحميل تفضيلات الإشعارات');
    await assertSubject(actor);
    await writeAccountRecord('privacy',{...stored,notifications:res.data.enabled,unsubscribePending:false},actor.id);return res.data.enabled;
  });
}

export async function setNotificationPreference(enabled:boolean){
  const actor=await subject();if(!actor)throw new Error('انتهت صلاحية الجلسة');
  return serialize(async()=>{
    await assertSubject(actor);const stored=await localPreferences(actor.id);
    if(!enabled)await writeAccountRecord('privacy',{...stored,notifications:false,unsubscribePending:true},actor.id);
    await sendPreference(actor,enabled);await assertSubject(actor);
    await writeAccountRecord('privacy',{...stored,notifications:enabled,unsubscribePending:false},actor.id);
  });
}

export async function registerForPushNotificationsAsync(): Promise<'registered'|'disabled'|'test_disabled'|'permission_denied'|'device_unavailable'|'error'> {
  try {
    const actor=await subject();
    if(!actor || !(await syncNotificationPreference())) return 'disabled';
    await assertSubject(actor);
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
    await assertSubject(actor);
    const result = await apiRequest<{success:boolean;data:{registered:boolean}}>('/devices/push-token',{method:'POST',token:actor.token,body:JSON.stringify({token,platform:Platform.OS})});
    return result.success && result.data.registered ? 'registered' : 'error';
  } catch { return 'error'; }
}
