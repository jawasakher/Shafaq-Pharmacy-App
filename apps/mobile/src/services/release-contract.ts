export type VerifiedRelease = { availableVersion: string; artifactUrl: string; sha256: string };
const versionPattern=/^\d+\.\d+\.\d+$/;
export function isNewerVersion(current:string,latest:string) {
  if(!versionPattern.test(current)||!versionPattern.test(latest))return false;
  const a=current.split('.').map(Number),b=latest.split('.').map(Number);
  if(![...a,...b].every(Number.isSafeInteger))return false;
  for(let i=0;i<3;i++){if(b[i]!==a[i])return b[i]>a[i];}return false;
}
export function validateReleaseContract(value:{availableVersion?:unknown;artifactUrl?:unknown;sha256?:unknown}): VerifiedRelease {
  const {availableVersion,artifactUrl,sha256}=value;
  if(typeof availableVersion!=='string'||!versionPattern.test(availableVersion)||!availableVersion.split('.').map(Number).every(Number.isSafeInteger))throw new Error('Invalid production version');
  const expected=`https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/download/v${availableVersion}/shafaq.apk`;
  if(artifactUrl!==expected)throw new Error('Release artifact identity mismatch');
  if(typeof sha256!=='string'||!/^[a-f0-9]{64}$/i.test(sha256))throw new Error('Missing or malformed checksum');
  return {availableVersion,artifactUrl:expected,sha256:sha256.toLowerCase()};
}
/** No native APK installer until both bytes and signing identity are verified. */
export const IN_APP_APK_INSTALL_ENABLED = false;
