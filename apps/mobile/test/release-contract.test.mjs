import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateReleaseContract,isNewerVersion,IN_APP_APK_INSTALL_ENABLED} from '../src/services/release-contract.ts';
const good={availableVersion:'1.2.3',artifactUrl:'https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/download/v1.2.3/shafaq.apk',sha256:'a'.repeat(64)};
test('only canonical production version URL and valid SHA-256 metadata are accepted',()=>{
 assert.deepEqual(validateReleaseContract(good),good);
 for(const invalid of [{...good,artifactUrl:'https://untrusted.invalid/shafaq.apk'},{...good,artifactUrl:good.artifactUrl+'?override=1'},{...good,availableVersion:'1.2.3-preview.1'},{...good,sha256:'123'},{...good,artifactUrl:good.artifactUrl.replace('v1.2.3','v1.2.2')}])assert.throws(()=>validateReleaseContract(invalid));
 assert.equal(isNewerVersion('1.2.2','1.2.3'),true);assert.equal(isNewerVersion('1.2.2','1.2.3-preview'),false);assert.equal(isNewerVersion('1.2.3','1.2.3'),false);
});
test('metadata verification is not binary signature verification; in-app installation remains blocked',()=>assert.equal(IN_APP_APK_INSTALL_ENABLED,false));
