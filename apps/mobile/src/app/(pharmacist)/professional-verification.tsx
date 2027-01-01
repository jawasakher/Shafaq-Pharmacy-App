import * as Crypto from 'expo-crypto';
import { useCallback,useRef,useState } from 'react';
import { router,useFocusEffect } from 'expo-router';
import { Pressable,ScrollView,View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedView } from '@/components/themed-view';
import { ThemedText } from '@/components/themed-text';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { VerificationWarning,VerificationDetailView,verificationUi as styles } from '@/components/verification/verification-ui';
import { APP_ENVIRONMENT } from '@/services/api';
import { apiRequest } from '@/services/api-client';
import { getCurrentUser } from '@/lib/auth';
import { kindForRole,syntheticVerificationPayload,verificationKinds,type VerificationKind,type VerificationRecord } from '@/services/verification-contract';
import { listOwnVerification,submitVerification } from '@/services/verification';

type Membership={id:string;role:'OWNER'|'PHARMACIST';pharmacy:{id:string;name:string;approvalStatus:string}};
const test=APP_ENVIRONMENT==='test';
export default function ProfessionalVerificationScreen(){
 const [records,setRecords]=useState<VerificationRecord[]>([]);
 const [memberships,setMemberships]=useState<Membership[]>([]);
 const [kind,setKind]=useState<VerificationKind|null>(null);
 const [pharmacy,setPharmacy]=useState<Membership['pharmacy']>();
 const [days,setDays]=useState(30);
 const [loading,setLoading]=useState(false);
 const [saving,setSaving]=useState(false);
 const [canSubmit,setCanSubmit]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const busy=useRef(false);
 const generation=useRef(0);
 const active=useRef(false);
 const request=useRef<AbortController|null>(null);
 const load=useCallback(async()=>{
  if(!test)return;const current=++generation.current;request.current?.abort();const controller=new AbortController();request.current=controller;
  setLoading(true);setCanSubmit(false);setError('');setRecords([]);setMemberships([]);setPharmacy(undefined);
  try{
   const [user,members,applications]=await Promise.all([getCurrentUser(),apiRequest<{success:boolean;data:Membership[]}>('/pharmacies/my-memberships',{signal:controller.signal}),listOwnVerification(controller.signal)]);
   if(current!==generation.current)return;
   const role=user?.role;const ownKind=kindForRole(role);if(!members.success||!ownKind)throw new Error('Invalid verification role');
   setKind(ownKind);setMemberships(members.data.filter(member=>member.role===role&&(role==='OWNER'?['PENDING_APPROVAL','APPROVED'].includes(member.pharmacy.approvalStatus):member.pharmacy.approvalStatus==='APPROVED')));setRecords(applications);setCanSubmit(true);
  }catch{if(current===generation.current&&!controller.signal.aborted)setError('تعذر تحميل سجل التحقق والعضويات لن يتم إرسال طلب جديد حتى يتم التحقق من الحالة');}
  finally{if(current===generation.current)setLoading(false);}
 },[]);
 useFocusEffect(useCallback(()=>{active.current=true;setNotice('');void load();return()=>{active.current=false;generation.current++;request.current?.abort();setRecords([]);setMemberships([]);setPharmacy(undefined);setCanSubmit(false);};},[load]));
 const blocked=(id:string)=>records.some(record=>record.pharmacyId===id&&record.kind===kind&&(record.effectiveStatus==='PENDING'||record.effectiveStatus==='APPROVED'));
 const submit=async()=>{
  if(!test||!kind||!pharmacy||!canSubmit||blocked(pharmacy.id)||busy.current||loading)return;
  busy.current=true;setSaving(true);setCanSubmit(false);setError('');setNotice('');
  try{
   const result=await submitVerification(syntheticVerificationPayload(kind,pharmacy.id,Crypto.randomUUID(),days));
   if(active.current)setNotice(`تم حفظ الطلب الاختباري #${result.id.slice(0,8)} للمراجعة الإدارية`);
  }catch{if(active.current)setNotice('لم نتأكد من حفظ الطلب حدّثنا حالة السجل قبل السماح بإعادة المحاولة');}
  finally{if(active.current)await load();busy.current=false;setSaving(false);}
 };
 return <ThemedView style={styles.container}><SafeAreaView style={styles.container}><ScrollView contentContainerStyle={styles.content}>
  <Pressable onPress={()=>router.back()} disabled={saving}><ThemedText style={styles.link}>العودة إلى حساب الصيدلية</ThemedText></Pressable>
  <ThemedText style={styles.title}>التحقق المهني وترخيص الصيدلية</ThemedText><VerificationWarning test={test}/>
  <ThemedText style={styles.body}>ترخيص المنشأة مستقل عن ترخيص مزاولة المهنة ولا يمنح امتلاك الصيدلية صلاحية الصيدلي</ThemedText>
  {test&&<>
   {!!notice&&<ThemedText accessibilityRole="alert" style={styles.body}>{notice}</ThemedText>}{!!error&&<ThemedText accessibilityRole="alert" style={styles.error}>{error}</ThemedText>}
   <PrimaryButton title="تحديث سجل التحقق" disabled={loading||saving} onPress={()=>void load()}/>
   {loading&&<ThemedText style={styles.body}>جارٍ تحميل السجل</ThemedText>}
   {!loading&&!error&&!records.length&&<ThemedText style={styles.body}>لا توجد طلبات تحقق بعد</ThemedText>}
   {records.map(record=><ShafaqCard key={record.id} variant="elevated" style={styles.card}><VerificationDetailView record={record}/></ShafaqCard>)}
   {kind&&canSubmit&&<ShafaqCard style={styles.card}>
    <ThemedText style={styles.heading}>طلب تحقق اختباري جديد</ThemedText><ThemedText style={styles.body}>{verificationKinds[kind]} · {kind==='PROFESSIONAL'?'لصاحب الحساب نفسه فقط':'للصيدلية التي تملك عضويتها النشطة'}</ThemedText>
    {!memberships.length&&<ThemedText style={styles.body}>لا توجد عضوية صيدلية مؤهلة لإرسال هذا الطلب</ThemedText>}
    {memberships.map(member=><Pressable key={member.id} disabled={saving||blocked(member.pharmacy.id)} accessibilityRole="radio" accessibilityState={{checked:pharmacy?.id===member.pharmacy.id,disabled:saving||blocked(member.pharmacy.id)}} style={[styles.option,pharmacy?.id===member.pharmacy.id&&styles.selected]} onPress={()=>setPharmacy(member.pharmacy)}><ThemedText style={styles.body}>{member.pharmacy.name}{blocked(member.pharmacy.id)?' · يوجد طلب قائم أو اعتماد فعّال':''}</ThemedText></Pressable>)}
    <ThemedText style={styles.body}>مدة صلاحية السجل الاصطناعي فقط</ThemedText><View style={styles.options}>{[7,30,90].map(value=><Pressable key={value} accessibilityRole="radio" accessibilityState={{checked:days===value}} disabled={saving} style={[styles.option,days===value&&styles.selected]} onPress={()=>setDays(value)}><ThemedText style={styles.body}>{value} يوماً</ThemedText></Pressable>)}</View>
    <ThemedText style={styles.body}>ينشئ التطبيق مرجعاً اصطناعياً وإصداراً اختبارياً تلقائياً دون إدخال أو رفع أي ترخيص حقيقي</ThemedText>
    <PrimaryButton title="إرسال طلب تحقق اختباري" disabled={saving||loading||!pharmacy||!canSubmit} onPress={()=>void submit()}/>
   </ShafaqCard>}
  </>}
 </ScrollView></SafeAreaView></ThemedView>;
}
