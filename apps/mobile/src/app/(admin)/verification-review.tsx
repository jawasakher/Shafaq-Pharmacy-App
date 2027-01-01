import { useCallback,useRef,useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Pressable,ScrollView,View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedView } from '@/components/themed-view';
import { ThemedText } from '@/components/themed-text';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { VerificationWarning,VerificationDetailView,VerificationSummaryView,verificationUi as styles } from '@/components/verification/verification-ui';
import { APP_ENVIRONMENT } from '@/services/api';
import { listVerificationQueue,getVerificationDetail,decideVerification } from '@/services/verification';
import { availableVerificationDecisions,verificationDecisionPayload,verificationStatuses,type VerificationRecord,type VerificationPage,type EffectiveVerificationStatus,type VerificationDecision } from '@/services/verification-contract';
const test=APP_ENVIRONMENT==='test';
const label:Record<VerificationDecision,string>={APPROVED:'قبول التحقق الاختباري',REJECTED:'رفض التحقق الاختباري',REVOKED:'إلغاء التحقق الاختباري'};
const filters:EffectiveVerificationStatus[]=['PENDING','APPROVED','REJECTED','REVOKED','EXPIRED'];
export default function VerificationReviewScreen(){
 const [queue,setQueue]=useState<VerificationPage>();const [detail,setDetail]=useState<VerificationRecord>();const [filter,setFilter]=useState<EffectiveVerificationStatus>('PENDING');
 const [decision,setDecision]=useState<VerificationDecision>();const [loading,setLoading]=useState(false);const [saving,setSaving]=useState(false);
 const [error,setError]=useState('');const [notice,setNotice]=useState('');const busy=useRef(false);const generation=useRef(0);const active=useRef(false);const request=useRef<AbortController|null>(null);
 const load=useCallback(async(page=1,status:EffectiveVerificationStatus='PENDING')=>{
  if(!test)return;const current=++generation.current;request.current?.abort();const controller=new AbortController();request.current=controller;
  setLoading(true);setError('');setQueue(undefined);setDetail(undefined);setDecision(undefined);setFilter(status);
  try{const result=await listVerificationQueue(page,status,controller.signal);if(current===generation.current)setQueue(result);}
  catch{if(current===generation.current&&!controller.signal.aborted)setError('تعذر تحميل طلبات التحقق تحققي من الجلسة والصلاحيات');}
  finally{if(current===generation.current)setLoading(false);}
 },[]);
 const open=useCallback(async(id:string)=>{
  if(!test)return;const current=++generation.current;request.current?.abort();const controller=new AbortController();request.current=controller;
  setLoading(true);setError('');setDetail(undefined);setDecision(undefined);
  try{const result=await getVerificationDetail(id,controller.signal);if(current===generation.current)setDetail(result);}
  catch{if(current===generation.current&&!controller.signal.aborted)setError('تعذر فتح تفاصيل الطلب');}
  finally{if(current===generation.current)setLoading(false);}
 },[]);
 useFocusEffect(useCallback(()=>{active.current=true;setNotice('');void load();return()=>{active.current=false;generation.current++;request.current?.abort();setQueue(undefined);setDetail(undefined);setDecision(undefined);};},[load]));
 const apply=async()=>{
  if(!detail||!decision||busy.current||loading||!test)return;let payload;try{payload=verificationDecisionPayload(detail,decision);}catch{setError('القرار غير متاح لحالة الطلب الحالية');return;}
  busy.current=true;setSaving(true);setError('');setNotice('');
  try{const result=await decideVerification(detail.id,payload);if(active.current){setDetail(result);setDecision(undefined);setNotice('تم حفظ القرار الاختباري');}}
  catch{if(active.current){setNotice('لم نتأكد من حفظ القرار أو تغيرت صلاحية الطلب حدّثنا تفاصيله يرجى مراجعتها قبل أي محاولة أخرى');await open(detail.id);}}
  finally{busy.current=false;setSaving(false);}
 };
 return <ThemedView style={styles.container}><SafeAreaView style={styles.container}><ScrollView contentContainerStyle={styles.content}>
  <ThemedText style={styles.title}>مراجعة طلبات التحقق</ThemedText><VerificationWarning test={test}/><ThemedText style={styles.body}>قرار المنشأة مستقل عن قرار الصيدلي ولا يعد أي قرار هنا ترخيصاً قانونياً</ThemedText>
  {test&&<>
   {!!error&&<ThemedText accessibilityRole="alert" style={styles.error}>{error}</ThemedText>}{!!notice&&<ThemedText accessibilityRole="alert" style={styles.body}>{notice}</ThemedText>}
   {!detail&&<>
    <View style={styles.options}>{filters.map(status=><Pressable key={status} disabled={saving||loading} style={[styles.option,filter===status&&styles.selected]} onPress={()=>void load(1,status)}><ThemedText style={styles.body}>{verificationStatuses[status]}</ThemedText></Pressable>)}</View>
    <PrimaryButton title="تحديث قائمة التحقق" disabled={saving||loading} onPress={()=>void load(1,filter)}/>
    {!loading&&queue&&!queue.items.length&&<ThemedText style={styles.body}>لا توجد طلبات في هذه القائمة</ThemedText>}
    {queue?.items.map(record=><ShafaqCard key={record.id} style={styles.card}><ThemedText style={styles.heading}>طلب تحقق #{record.id.slice(0,8)}</ThemedText><VerificationSummaryView record={record}/><PrimaryButton title="فتح طلب التحقق" disabled={saving||loading} onPress={()=>void open(record.id)}/></ShafaqCard>)}
    {queue&&queue.page>1&&<PrimaryButton title="الصفحة السابقة" disabled={saving||loading} onPress={()=>void load(queue.page-1,filter)}/>}
    {queue&&queue.page*queue.limit<queue.total&&<PrimaryButton title="الصفحة التالية" disabled={saving||loading} onPress={()=>void load(queue.page+1,filter)}/>}
   </>}
   {loading&&<ThemedText style={styles.body}>جارٍ التحميل</ThemedText>}
   {detail&&<ShafaqCard variant="elevated" style={styles.card}><VerificationDetailView record={detail}/>
    {!decision&&availableVerificationDecisions(detail).map(value=><PrimaryButton key={value} title={label[value]} disabled={saving||loading} onPress={()=>setDecision(value)}/>)}
    {decision&&<><ThemedText style={styles.warning}>القرار {label[decision]} يخص سجلاً اصطناعياً فقط هل تريد تأكيده</ThemedText><PrimaryButton title="تأكيد القرار الاختباري" disabled={saving||loading} onPress={()=>void apply()}/><Pressable disabled={saving} onPress={()=>setDecision(undefined)}><ThemedText style={styles.link}>التراجع عن الاختيار</ThemedText></Pressable></>}
    <PrimaryButton title="تحديث تفاصيل التحقق" disabled={saving||loading} onPress={()=>void open(detail.id)}/><Pressable disabled={saving} onPress={()=>{setNotice('');void load(1,filter);}}><ThemedText style={styles.link}>العودة إلى القائمة</ThemedText></Pressable>
   </ShafaqCard>}
  </>}
 </ScrollView></SafeAreaView></ThemedView>;
}
