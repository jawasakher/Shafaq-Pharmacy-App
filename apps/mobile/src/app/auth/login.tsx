import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/ui/primary-button';
import { SecondaryButton } from '@/components/ui/secondary-button';
import { ScreenHeader } from '@/components/ui/screen-header';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { BrandLogo } from '@/components/ui/brand-logo';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { saveSession } from '@/lib/auth';
import { apiRequest } from '@/services/api-client';

export default function LoginScreen() {
  const { role } = useLocalSearchParams<{ role?: string }>();
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'request' | 'verify' | 'mfa'>('request');
  const [preMfa, setPreMfa] = useState<{ token: string; setupRequired: boolean } | null>(null);
  const [setupKey, setSetupKey] = useState<string>();
  const [mfaCode, setMfaCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState('');
  const pendingRequest = useRef(false);

  const roleTitle =
    role === 'admin' ? 'الإدارة' : role === 'pharmacist'
      ? 'الصيدلية'
      : role === 'delivery'
      ? 'خدمة التوصيل'
      : 'المستخدم';

  const roleIcon =
    role === 'admin' ? '◇' : role === 'pharmacist'
      ? '💊'
      : role === 'delivery'
      ? '🚚'
      : '👤';

  const formatPhoneNumber = (input: string) => {
    let cleaned = input.trim();
    if (cleaned.startsWith('0')) {
      cleaned = '+963' + cleaned.slice(1);
    } else if (cleaned && !cleaned.startsWith('+')) {
      cleaned = '+' + cleaned;
    }
    return cleaned;
  };

  const handleRequestOtp = async () => {
    if(pendingRequest.current) return;
    setErrorText('');
    const rawEmail = email.trim();
    const rawUsername = username.trim();
    const rawPhone = phone.trim();

    if (!rawEmail || !rawEmail.includes('@')) {
      setErrorText('يرجى إدخال البريد الإلكتروني بشكل صحيح');
      return;
    }

    if ((!role || role === 'customer') && !rawUsername) {
      setErrorText('يرجى إدخال اسم المستخدم');
      return;
    }

    if (!rawPhone) {
      setErrorText('يرجى إدخال رقم الهاتف بشكل صحيح');
      return;
    }

    const formattedPhone = formatPhoneNumber(rawPhone);
    const requestPurpose = ['pharmacist', 'delivery', 'admin'].includes(role || '') ? 'INTERNAL' : 'CUSTOMER';

    pendingRequest.current=true;
    try {
      setLoading(true);
      await apiRequest('/auth/otp/request', {
        method: 'POST',
        anonymous: true,
        body: JSON.stringify({
          email: rawEmail,
          username: rawUsername,
          phone: formattedPhone,
          purpose: requestPurpose,
        }),
      });
      Alert.alert('تم إرسال الرمز', `تم إرسال رمز التحقق إلى بريدك الإلكتروني: ${rawEmail}`);
      setStep('verify');
    } catch (error: any) {
      setErrorText(error.message || 'فشل إرسال رمز التحقق إلى البريد الإلكتروني');
    } finally {
      pendingRequest.current=false;
      setLoading(false);
    }
  };

  const handleVerifyAndLogin = async () => {
    if(pendingRequest.current) return;
    setErrorText('');
    const formattedPhone = formatPhoneNumber(phone);
    const trimmedCode = code.trim();

    if (!/^\d{6}$/.test(trimmedCode)) {
      setErrorText('يرجى إدخال رمز التحقق المكون من ستة أرقام');
      return;
    }

    pendingRequest.current=true;
    try {
      setLoading(true);

      const requestPurpose = ['pharmacist', 'delivery', 'admin'].includes(role || '') ? 'INTERNAL' : 'CUSTOMER';

      const res = await apiRequest<{
        success: boolean;
        data: {
          user: { id: string; name: string; phone: string; role: string };
          session: { token: string };
          requiresMfa?: boolean;
          setupRequired?: boolean;
        };
      }>('/auth/otp/verify', {
        method: 'POST',
        anonymous: true,
        body: JSON.stringify({
          email: email.trim(),
          username: username.trim(),
          phone: formattedPhone,
          code: trimmedCode,
          purpose: requestPurpose,
        }),
      });

      if (res.success && res.data) {
        const serverRole = res.data.user.role;
        const requestedRoleMap: Record<string, string> = {
          'pharmacist': 'PHARMACIST',
          'delivery': 'DRIVER',
          'customer': 'CUSTOMER',
          'admin': 'ADMIN',
        };

        const expectedRole = requestedRoleMap[role || 'customer'];

        if (serverRole !== expectedRole && !(expectedRole === 'PHARMACIST' && serverRole === 'OWNER')) {
          // Discard the server session when the requested UI role does not match.
          await apiRequest(res.data.requiresMfa ? '/auth/mfa/cancel' : '/auth/logout', {method:'POST',token:res.data.session.token}).catch(() => undefined);
          setErrorText('حسابك غير مصرح له بالدخول لهذه الواجهة');
          setLoading(false);
          return;
        }

        if (serverRole === 'ADMIN') {
          if (!res.data.requiresMfa) throw new Error('يلزم التحقق الثنائي لدخول الإدارة');
          setPreMfa({ token: res.data.session.token, setupRequired: Boolean(res.data.setupRequired) });
          setCode('');
          setStep('mfa');
          return;
        }

        await saveSession(res.data.session.token, {
          id: res.data.user.id,
          name: res.data.user.name || formattedPhone,
          phone: res.data.user.phone,
          role: serverRole,
        });


      }
    } catch (error: any) {
      setErrorText(error.message || 'رمز التحقق غير صحيح أو منتهي الصلاحية');
    } finally {
      pendingRequest.current=false;
      setLoading(false);
    }
  };

  const handleSetupMfa = async () => {
    if (!preMfa || pendingRequest.current) return;
    pendingRequest.current=true; setErrorText(''); setLoading(true);
    try {
      const res = await apiRequest<{success:boolean; data:{secret:string}}>('/auth/mfa/setup', {method:'POST',token:preMfa.token});
      if (!res.success || !res.data.secret) throw new Error('تعذر إعداد التحقق الثنائي');
      setSetupKey(res.data.secret);
    } catch (error) { setErrorText(error instanceof Error ? error.message : 'تعذر إعداد التحقق الثنائي'); }
    finally { pendingRequest.current=false; setLoading(false); }
  };

  const handleVerifyMfa = async () => {
    if (!preMfa || pendingRequest.current || !/^\d{6}$/.test(mfaCode.trim())) return;
    pendingRequest.current=true; setErrorText(''); setLoading(true);
    try {
      const res = await apiRequest<{success:boolean; data:{user:{id:string;name:string;phone:string;role:string};session:{token:string}}}>(preMfa.setupRequired ? '/auth/mfa/enable' : '/auth/mfa/verify', {method:'POST',token:preMfa.token,body:JSON.stringify({code:mfaCode.trim()})});
      if (!res.success || res.data.user.role !== 'ADMIN') throw new Error('لم يتم التحقق من صلاحيات الإدارة');
      await saveSession(res.data.session.token, res.data.user);
      setPreMfa(null); setMfaCode(''); setSetupKey(undefined);

    } catch (error) { setErrorText(error instanceof Error ? error.message : 'تعذر التحقق'); }
    finally { pendingRequest.current=false; setLoading(false); }
  };

  const handleCancelMfa = async () => {
    if(pendingRequest.current) return;
    pendingRequest.current=true; setLoading(true); setErrorText('');
    try {if(preMfa) await apiRequest('/auth/mfa/cancel',{method:'POST',token:preMfa.token});}
    catch {setErrorText('تعذر تأكيد إلغاء الجلسة المؤقتة وستنتهي تلقائياً');}
    finally {setPreMfa(null);setMfaCode('');setSetupKey(undefined);setCode('');setStep('request');pendingRequest.current=false;setLoading(false);}
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.keyboardView}
        >
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            <View style={{ marginBottom: 16, alignItems: 'flex-end' }}>
              <BrandLogo size="small" />
            </View>
            <ScreenHeader title={`تسجيل دخول ${roleTitle}`} subtitle="نظام المصادقة عبر البريد الإلكتروني ورقم الهاتف" />

            <ShafaqCard variant="elevated" style={styles.card}>
              <View style={styles.userIconRow}>
                <View style={styles.iconCircle}>
                  <ThemedText style={styles.userEmoji}>{roleIcon}</ThemedText>
                </View>
              </View>

              <View style={styles.formGroup}>
                {/* 1. Email */}
                <ThemedText style={styles.label}>1. البريد الإلكتروني (لتلقي الرمز)</ThemedText>
                <TextInput
                  value={email}
                  onChangeText={setEmail}
                  placeholder="example@domain.com"
                  placeholderTextColor="#94a3b8"
                  keyboardType="email-address"
                  autoCapitalize="none"
                  style={styles.input}
                  textAlign="right"
                  editable={step === 'request' && !loading}
                />

                {/* 2. Username */}
                <ThemedText style={styles.label}>2. اسم المستخدم</ThemedText>
                <TextInput
                  value={username}
                  onChangeText={setUsername}
                  placeholder="أدخل اسم المستخدم الكامل"
                  placeholderTextColor="#94a3b8"
                  style={styles.input}
                  textAlign="right"
                  editable={step === 'request' && !loading}
                />

                {/* 3. Phone */}
                <ThemedText style={styles.label}>3. رقم الهاتف المحمول</ThemedText>
                <TextInput
                  value={phone}
                  onChangeText={setPhone}
                  placeholder="0996483293"
                  placeholderTextColor="#94a3b8"
                  keyboardType="phone-pad"
                  style={styles.input}
                  textAlign="right"
                  editable={step === 'request' && !loading}
                />

                {/* OTP Code Step 2 */}
                {step === 'verify' && (
                  <>
                    <View style={styles.divider} />
                    <ThemedText style={styles.label}>رمز التحقق (وصلك على البريد الإلكتروني)</ThemedText>
                    <TextInput
                      value={code}
                      onChangeText={setCode}
                      placeholder="أدخل رمز التحقق المكون من 6 أرقام"
                      placeholderTextColor="#94a3b8"
                      keyboardType="number-pad"
                      style={[styles.input, styles.otpInput]}
                      textAlign="center"
                    />
                  </>
                )}

                {errorText ? <ThemedText accessibilityRole="alert" style={{color:'#A93636',textAlign:'right',marginTop:8}}>{errorText}</ThemedText> : null}
                <View style={styles.spacer} />

                {step === 'request' ? (
                  <PrimaryButton
                    title={loading ? 'جاري إرسال الرمز للإيميل...' : 'إرسال رمز التحقق للإيميل'}
                    onPress={handleRequestOtp}
                    disabled={loading}
                  />
                ) : step === 'verify' ? (
                  <View style={{ gap: 12 }}>
                    <PrimaryButton
                      title={loading ? 'جاري التحقق...' : 'تسجيل الدخول'}
                      onPress={handleVerifyAndLogin}
                      disabled={loading}
                    />
                    <SecondaryButton
                      title="تغيير البيانات والبريد"
                      onPress={() => {
                        if(pendingRequest.current) return;
                        setErrorText('');
                        setStep('request');
                        setCode('');
                      }}
                    />
                  </View>
                ) : (
                  <View style={{ gap: 12 }}>
                    <ThemedText style={styles.label}>التحقق الثنائي للإدارة</ThemedText>
                    {preMfa?.setupRequired && !setupKey ? (
                      <PrimaryButton title="إعداد تطبيق المصادقة" onPress={handleSetupMfa} disabled={loading} />
                    ) : (
                      <>
                        {setupKey && <ThemedText selectable style={styles.label}>أضف مفتاح الإعداد إلى تطبيق المصادقة واحفظه بمكان آمن ثم أدخل الرمز {setupKey}</ThemedText>}
                        <TextInput value={mfaCode} onChangeText={setMfaCode} keyboardType="number-pad" placeholder="رمز المصادقة المؤلف من ستة أرقام" style={styles.input} maxLength={6} />
                        <PrimaryButton title="تأكيد التحقق" onPress={handleVerifyMfa} disabled={loading || mfaCode.trim().length !== 6} />
                      </>
                    )}
                    <SecondaryButton title="العودة لتسجيل الدخول" onPress={handleCancelMfa} />
                  </View>
                )}
              </View>
            </ShafaqCard>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#EAFBFD',
  },
  safeArea: {
    flex: 1,
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    padding: 24,
    paddingVertical: 32,
    flexGrow: 1,
    justifyContent: 'center',
  },
  card: {
    borderColor: '#BDE8EF',
  },
  userIconRow: {
    alignItems: 'center',
    marginBottom: 16,
  },
  iconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#DDF7FC',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#9DDFE9',
    overflow: 'visible',
  },
  userEmoji: {
    fontSize: 32,
    lineHeight: 40,
    textAlign: 'center',
  },
  formGroup: {
    gap: 12,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: '#16485C',
    textAlign: 'right',
  },
  input: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#D9EEF4',
    backgroundColor: '#F4FCFE',
    paddingHorizontal: 16,
    fontSize: 14,
    color: '#16485C',
    textAlign: 'right',
  },
  otpInput: {
    borderColor: '#19A9CC',
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 4,
    backgroundColor: '#EAFBFD',
  },
  divider: {
    height: 1,
    backgroundColor: '#BDE8EF',
    marginVertical: 8,
  },
  spacer: {
    height: 8,
  },
});
