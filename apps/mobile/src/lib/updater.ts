import Constants from 'expo-constants';
import { Alert } from 'react-native';
import { apiRequest } from '@/services/api-client';
import { APP_ENVIRONMENT } from '@/services/api';
import { isNewerVersion, validateReleaseContract, type VerifiedRelease } from '@/services/release-contract';

export async function fetchVerifiedRelease():Promise<(VerifiedRelease & {releaseNotes:string;hasUpdate:boolean})|null>{
  if(APP_ENVIRONMENT!=='production')return null;
  const currentVersion=Constants.expoConfig?.version||'0.0.0';
  const res=await apiRequest<{success:boolean;data:{availableVersion:string;artifactUrl:string;sha256:string;releaseNotes:string;hasUpdate:boolean}}>(`/app-updates/latest?platform=android&version=${encodeURIComponent(currentVersion)}`,{anonymous:true});
  if(!res.success)throw new Error('Release unavailable');
  const verified=validateReleaseContract(res.data);
  return {...verified,releaseNotes:res.data.releaseNotes,hasUpdate:res.data.hasUpdate&&isNewerVersion(currentVersion,verified.availableVersion)};
}

/** No automatic OTA download or APK installation. Query only the verified backend metadata. */
export async function promptUpdateIfAvailable() {
  if(APP_ENVIRONMENT!=='production')return;
  try {
    const update=await fetchVerifiedRelease();
    if(update?.hasUpdate)Alert.alert('يتوفر إصدار أحدث',`الإصدار ${update.availableVersion} متاح للمراجعة`,[
      {text:'لاحقاً',style:'cancel'},
      {text:'مراجعة التحديث',onPress:()=>{void import('expo-router').then(({router})=>router.push('/update' as any));}},
    ]);
  } catch { /* No fabricated update on failed verification. */ }
}
