import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { ThemedText } from '@/components/themed-text';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ApiError } from '@/services/api-client';
import { createTicket, getTicket, hasPendingSupportWrite, listTickets, retryPendingSupportWrite, sendTicketMessage, updateTicketStatus } from '@/services/support';
import { categories, statuses, createTicketPayload, createMessagePayload, createStatusPayload, type TicketCategory, type TicketStatus, type TicketDetail, type TicketPage } from '@/services/support-contract';
import { listOrders, orderStatusLabel } from '@/services/orders';

type OwnOrder = {id:string;status:string;createdAt:string};
const formatDate=(value:string)=>new Date(value).toLocaleString('ar');
export function SupportPanel({admin=false}:{admin?:boolean}) {
  const [items,setItems]=useState<TicketPage>();
  const [detail,setDetail]=useState<TicketDetail>();
  const [filter,setFilter]=useState<TicketStatus>();
  const [loading,setLoading]=useState(false);
  const [saving,setSaving]=useState(false);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [creating,setCreating]=useState(false);
  const [category,setCategory]=useState<TicketCategory>('GENERAL');
  const [subject,setSubject]=useState('');
  const [description,setDescription]=useState('');
  const [message,setMessage]=useState('');
  const [linkOrder,setLinkOrder]=useState<OwnOrder>();
  const [orders,setOrders]=useState<OwnOrder[]>([]);
  const [showOrders,setShowOrders]=useState(false);
  const [orderCursor,setOrderCursor]=useState<string|null>(null);
  const [ordersLoading,setOrdersLoading]=useState(false);
  const [ordersError,setOrdersError]=useState('');
  const readGeneration=useRef(0);
  const visibilityGeneration=useRef(0);
  const orderGeneration=useRef(0);
  const readAbort=useRef<AbortController|null>(null);
  const inFlight=useRef(false);
  const refreshList=useCallback(async(page=1,status?:TicketStatus)=>{
    const current=++readGeneration.current;
    readAbort.current?.abort();const controller=new AbortController();readAbort.current=controller;
    setLoading(true);setError('');setItems(undefined);
    try {const result=await listTickets(admin,page,status,controller.signal);if(current===readGeneration.current)setItems(result);}
    catch{if(current===readGeneration.current&&!controller.signal.aborted)setError('تعذر تحميل طلبات الدعم تحققي من الاتصال وأعيدي المحاولة');}
    finally{if(current===readGeneration.current)setLoading(false);}
  },[admin]);
  const openDetail=useCallback(async(id:string,preserveMessage=false)=>{
    const current=++readGeneration.current;
    readAbort.current?.abort();const controller=new AbortController();readAbort.current=controller;
    setLoading(true);setError('');setDetail(undefined);if(!preserveMessage)setMessage('');
    try{const result=await getTicket(admin,id,controller.signal);if(current===readGeneration.current)setDetail(result);}
    catch{if(current===readGeneration.current&&!controller.signal.aborted)setError('تعذر فتح التذكرة تحققي من صلاحيتك والاتصال');}
    finally{if(current===readGeneration.current)setLoading(false);}
  },[admin]);
  useFocusEffect(useCallback(()=>{
    const visible=++visibilityGeneration.current;
    setDetail(undefined);setMessage('');setNotice('');setPending(false);setFilter(undefined);setCreating(false);
    setSubject('');setDescription('');setLinkOrder(undefined);setOrders([]);setShowOrders(false);setOrderCursor(null);setOrdersError('');
    void hasPendingSupportWrite(admin).then(value=>{if(visibilityGeneration.current===visible)setPending(value);});
    void refreshList();
    return()=>{visibilityGeneration.current++;readGeneration.current++;orderGeneration.current++;readAbort.current?.abort();setItems(undefined);setDetail(undefined);setOrders([]);};
  },[admin,refreshList]));
  const loadOwnOrders=async(cursor?:string)=>{
    if(admin||ordersLoading||saving||pending)return;
    const current=++orderGeneration.current;
    setOrdersLoading(true);setOrdersError('');setShowOrders(true);
    try{const page=await listOrders(cursor);
      const metadata=page.items.map(({id,status,createdAt})=>({id,status,createdAt}));
      if(orderGeneration.current===current){setOrders(previous=>cursor?[...previous,...metadata]:metadata);setOrderCursor(page.nextCursor);}
    }catch{if(orderGeneration.current===current)setOrdersError('تعذر تحميل طلباتك يمكن إعادة المحاولة أو المتابعة دون ربط طلب');}
    finally{if(orderGeneration.current===current)setOrdersLoading(false);}
  };
  const runWrite=async(action:()=>Promise<TicketDetail>,retry=false)=>{
    if(inFlight.current||loading||(!retry&&pending))return;
    const visible=visibilityGeneration.current;
    inFlight.current=true;setSaving(true);setError('');setNotice('');
    try{
      const ticket=await action();
      if(visibilityGeneration.current!==visible)return;
      setPending(false);setDetail(ticket);setMessage('');setCreating(false);setSubject('');setDescription('');setLinkOrder(undefined);setOrders([]);setShowOrders(false);setNotice('تم حفظ الإجراء في تذكرة الدعم');
    }catch(cause){
      const uncertain=await hasPendingSupportWrite(admin).catch(()=>true);
      if(visibilityGeneration.current!==visible)return;
      setPending(uncertain);
      if(uncertain)setError('لم نتأكد من حفظ الإجراء أعيدي محاولة الإرسال نفسها دون إنشاء تذكرة أو إجراء آخر');
      else if(cause instanceof ApiError&&cause.status===409){setNotice('تغيرت التذكرة منذ فتحها حدّثنا بياناتها يرجى مراجعتها قبل الإرسال مجدداً');if(detail)await openDetail(detail.id,true);else await refreshList(1,filter);}
      else setError('تعذر حفظ الإجراء تحققي من البيانات والصلاحيات ثم حاولي مجدداً');
    }finally{inFlight.current=false;setSaving(false);}
  };
  function submit(){
    let body;try{body=createTicketPayload(category,subject,description,linkOrder?.id);}catch{setError('أدخلي عنواناً ووصفاً واضحين ضمن حدود الحقول');return;}
    void runWrite(()=>createTicket(body));
  }
  function reply(){
    if(!detail)return;let body;try{body=createMessagePayload(message,detail.version);}catch{setError('أدخلي رسالة صالحة');return;}
    void runWrite(()=>sendTicketMessage(admin,detail.id,body));
  }
  function changeStatus(status:'IN_REVIEW'|'RESOLVED'){
    if(!admin||!detail)return;const body=createStatusPayload(status,detail.version);void runWrite(()=>updateTicketStatus(detail.id,body));
  }
  const disabled=saving||loading||pending;
  return <View style={styles.panel}>
    <ThemedText style={styles.title}>{admin?'تذاكر الدعم':'دعم شَفَق'}</ThemedText>
    <ThemedText style={styles.body}>{admin?'اطلع على بيانات قائمة التذاكر وافتح التذكرة للاطلاع على محتواها والرد عليها':'أرسلي استفساراً عن استخدام التطبيق أو متابعة طلبك وتابعي رد الدعم هنا'}</ThemedText>
    <ThemedText style={styles.warning}>هذه الخدمة ليست للطوارئ أو الاستشارات الطبية ولا تنفذ دفعاً أو استرداداً أو إلغاء طلب لا تكتبي بيانات صحية أو أسراراً أو أرقام هوية أو بطاقة دفع ولا ترسلي وصفات أو مرفقات</ThemedText>
    {!!notice&&<ThemedText accessibilityRole="alert" style={styles.body}>{notice}</ThemedText>}
    {!!error&&<ThemedText accessibilityRole="alert" style={styles.error}>{error}</ThemedText>}
    {pending&&<ShafaqCard style={styles.card}><ThemedText style={styles.warning}>هناك إجراء غير مؤكد أعيدي المحاولة نفسها قبل انتهاء الجلسة أو مرور نصف ساعة راجعي قائمة التذاكر قبل إنشاء إجراء جديد عند فقدان الجلسة</ThemedText><PrimaryButton title="إعادة محاولة الإجراء السابق" disabled={saving||loading} onPress={()=>void runWrite(()=>retryPendingSupportWrite(admin),true)}/></ShafaqCard>}
    {!admin&&!creating&&!detail&&<PrimaryButton title="إنشاء تذكرة دعم" disabled={disabled} onPress={()=>{setCreating(true);setError('');setNotice('');}}/>}
    {creating&&!admin&&<ShafaqCard variant="elevated" style={styles.card}>
      <ThemedText style={styles.heading}>تذكرة جديدة</ThemedText>
      <View style={styles.options}>{(Object.keys(categories) as TicketCategory[]).map(value=><Pressable key={value} accessibilityRole="radio" accessibilityState={{checked:category===value}} disabled={disabled} style={[styles.option,category===value&&styles.selected]} onPress={()=>setCategory(value)}><ThemedText style={styles.body}>{categories[value]}</ThemedText></Pressable>)}</View>
      <TextInput value={subject} onChangeText={setSubject} accessibilityLabel="عنوان التذكرة" placeholder="عنوان التذكرة" maxLength={120} editable={!disabled} style={styles.input}/>
      <TextInput value={description} onChangeText={setDescription} accessibilityLabel="وصف المشكلة" placeholder="وصف المشكلة دون بيانات شخصية أو صحية" maxLength={2000} editable={!disabled} multiline style={[styles.input,styles.multiline]}/>
      <ThemedText style={styles.body}>{linkOrder?`الطلب المرتبط #${linkOrder.id.slice(0,8)}`:'لا يوجد طلب مرتبط'}</ThemedText>
      {linkOrder&&<Pressable disabled={disabled} onPress={()=>setLinkOrder(undefined)}><ThemedText style={styles.link}>إزالة ارتباط الطلب</ThemedText></Pressable>}
      <PrimaryButton title="اختيار طلب من طلباتي إن رغبت" disabled={disabled||ordersLoading} onPress={()=>void loadOwnOrders()}/>
      {showOrders&&<View style={styles.card}>
        {ordersLoading&&<ThemedText style={styles.body}>جارٍ تحميل الطلبات</ThemedText>}
        {!!ordersError&&<ThemedText style={styles.error}>{ordersError}</ThemedText>}
        {!orders.length&&!ordersLoading&&!ordersError&&<ThemedText style={styles.body}>لا توجد طلبات</ThemedText>}
        {orders.map(order=><Pressable key={order.id} style={[styles.option,linkOrder?.id===order.id&&styles.selected]} disabled={disabled} onPress={()=>{setLinkOrder(order);setShowOrders(false);}}><ThemedText style={styles.body}>طلب #{order.id.slice(0,8)} · {orderStatusLabel(order.status)} · {formatDate(order.createdAt)}</ThemedText></Pressable>)}
        {orderCursor&&<PrimaryButton title="المزيد من الطلبات" disabled={disabled||ordersLoading} onPress={()=>void loadOwnOrders(orderCursor)}/>}
      </View>}
      <PrimaryButton title="إرسال تذكرة الدعم" disabled={disabled||!subject.trim()||!description.trim()} onPress={submit}/>
      <Pressable disabled={disabled} onPress={()=>setCreating(false)}><ThemedText style={styles.link}>العودة إلى التذاكر</ThemedText></Pressable>
    </ShafaqCard>}
    {detail&&<ShafaqCard variant="elevated" style={styles.card}>
      <ThemedText style={styles.heading}>{detail.subject}</ThemedText>
      <ThemedText style={styles.body}>تذكرة #{detail.id.slice(0,8)} · {categories[detail.category]} · {statuses[detail.status]}</ThemedText>
      {detail.orderId&&<ThemedText style={styles.body}>مرتبطة بطلب #{detail.orderId.slice(0,8)}</ThemedText>}
      <ThemedText style={styles.body}>{detail.description}</ThemedText>
      <ThemedText style={styles.body}>{formatDate(detail.createdAt)}</ThemedText>
      <ThemedText style={styles.heading}>المحادثة</ThemedText>
      {detail.messages.length===0&&<ThemedText style={styles.body}>لا توجد ردود بعد</ThemedText>}
      {detail.messages.map(entry=><View key={entry.id} style={styles.message}><ThemedText style={styles.heading}>{entry.authorRole==='ADMIN'?'الدعم':'العميل'}</ThemedText><ThemedText style={styles.body}>{entry.message}</ThemedText><ThemedText style={styles.body}>{formatDate(entry.createdAt)}</ThemedText></View>)}
      {detail.status!=='RESOLVED'&&<>
        <TextInput accessibilityLabel="رسالة الدعم" placeholder="اكتبي رسالة دون بيانات حساسة" value={message} onChangeText={setMessage} maxLength={2000} multiline editable={!disabled} style={[styles.input,styles.multiline]}/>
        <PrimaryButton title="إرسال الرد" onPress={reply} disabled={disabled||!message.trim()}/>
        {admin&&detail.status==='OPEN'&&<PrimaryButton title="بدء المراجعة" onPress={()=>changeStatus('IN_REVIEW')} disabled={disabled}/>}
        {admin&&detail.status==='IN_REVIEW'&&<PrimaryButton title="اعتماد إتمام معالجة التذكرة" onPress={()=>changeStatus('RESOLVED')} disabled={disabled}/>}
      </>}
      {detail.status==='RESOLVED'&&<ThemedText style={styles.body}>التذكرة مغلقة للردود الجديدة</ThemedText>}
      <PrimaryButton title="تحديث التذكرة" disabled={disabled} onPress={()=>void openDetail(detail.id,true)}/>
      <Pressable disabled={disabled} onPress={()=>{setDetail(undefined);setMessage('');setNotice('');void refreshList(1,filter);}}><ThemedText style={styles.link}>العودة إلى قائمة التذاكر</ThemedText></Pressable>
    </ShafaqCard>}
    {!detail&&!creating&&<>
      {admin&&<View style={styles.options}><Pressable disabled={disabled} style={[styles.option,!filter&&styles.selected]} onPress={()=>{setFilter(undefined);void refreshList();}}><ThemedText style={styles.body}>كل الحالات</ThemedText></Pressable>{(Object.keys(statuses) as TicketStatus[]).map(status=><Pressable key={status} disabled={disabled} style={[styles.option,status===filter&&styles.selected]} onPress={()=>{setFilter(status);void refreshList(1,status);}}><ThemedText style={styles.body}>{statuses[status]}</ThemedText></Pressable>)}</View>}
      <PrimaryButton title="تحديث قائمة التذاكر" disabled={disabled} onPress={()=>void refreshList(1,filter)}/>
      {loading&&<ThemedText style={styles.body}>جارٍ تحميل التذاكر</ThemedText>}
      {items&&!items.items.length&&<ThemedText style={styles.body}>لا توجد تذاكر في هذه القائمة</ThemedText>}
      {items?.items.map(ticket=><ShafaqCard key={ticket.id} style={styles.card}>
        <ThemedText style={styles.heading}>{admin?`تذكرة #${ticket.id.slice(0,8)}`:ticket.subject??`تذكرة #${ticket.id.slice(0,8)}`}</ThemedText>
        <ThemedText style={styles.body}>{categories[ticket.category]} · {statuses[ticket.status]}</ThemedText>
        <ThemedText style={styles.body}>آخر تحديث {formatDate(ticket.updatedAt)}</ThemedText>
        <PrimaryButton title="فتح التذكرة" disabled={disabled} onPress={()=>void openDetail(ticket.id)}/>
      </ShafaqCard>)}
      {items&&items.page>1&&<PrimaryButton title="الصفحة السابقة" disabled={disabled} onPress={()=>void refreshList(items.page-1,filter)}/>}
      {items&&items.page*items.limit<items.total&&<PrimaryButton title="الصفحة التالية" disabled={disabled} onPress={()=>void refreshList(items.page+1,filter)}/>}
    </>}
  </View>;
}
const styles=StyleSheet.create({panel:{gap:14},title:{fontSize:24,fontWeight:'800',color:'#16485C',textAlign:'right'},heading:{fontSize:17,fontWeight:'700',color:'#16485C',textAlign:'right'},body:{color:'#527F8C',fontSize:14,textAlign:'right'},warning:{color:'#854D0E',backgroundColor:'#FFF4DB',padding:10,borderRadius:8,textAlign:'right',lineHeight:22},error:{color:'#B91C1C',textAlign:'right'},link:{color:'#087EA4',fontWeight:'700',textAlign:'center',padding:8},card:{gap:12},options:{flexDirection:'row-reverse',flexWrap:'wrap',gap:6},option:{padding:10,borderRadius:10,borderWidth:1,borderColor:'#BDE8EF',backgroundColor:'#fff'},selected:{borderColor:'#19A9CC',backgroundColor:'#D7F3F7'},input:{backgroundColor:'#fff',borderWidth:1,borderColor:'#BDE8EF',borderRadius:10,padding:12,color:'#16485C',textAlign:'right'},multiline:{minHeight:100,textAlignVertical:'top'},message:{backgroundColor:'#F1FBFD',borderRadius:10,padding:10,gap:6}});
