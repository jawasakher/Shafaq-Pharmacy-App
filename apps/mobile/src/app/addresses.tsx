import { router,useFocusEffect } from 'expo-router';
import { useCallback,useRef,useState } from 'react';
import { Pressable,RefreshControl,ScrollView,StyleSheet,Text,View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { listAddresses,deleteAddress,addressTypeLabels,type Address } from '@/services/addresses';

export default function AddressesScreen() {
  const [addresses,setAddresses]=useState<Address[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [confirm,setConfirm]=useState<string>();
  const [busy,setBusy]=useState(false);
  const requestId=useRef(0);
  const inFlight=useRef(false);
  const load=useCallback(async()=>{
    const id=++requestId.current;setLoading(true);setError('');
    try {const result=await listAddresses();if(requestId.current===id)setAddresses(result);}
    catch {if(requestId.current===id){setAddresses([]);setError('تعذر تحميل عناوينك تحققي من الاتصال');}}
    finally{if(requestId.current===id)setLoading(false);}
  },[]);
  useFocusEffect(useCallback(()=>{void load();return()=>{++requestId.current;setAddresses([]);setConfirm(undefined);};},[load]));
  const remove=async(id:string)=>{
    if(inFlight.current||confirm!==id)return;inFlight.current=true;setBusy(true);setError('');
    try{await deleteAddress(id);setConfirm(undefined);await load();}
    catch{setError('تعذر تأكيد حذف العنوان حدّثي القائمة للتحقق من حالته');}
    finally{inFlight.current=false;setBusy(false);}
  };
  return <SafeAreaView style={styles.container}>
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={load}/>}>
      <Pressable onPress={()=>router.back()}><Text style={styles.link}>العودة</Text></Pressable>
      <Text style={styles.title}>عناويني</Text>
      <Text style={styles.body}>إدارة عناوين التوصيل المسجلة</Text>
      {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!loading&&!error&&!addresses.length&&<Text style={styles.body}>لا توجد عناوين مسجلة</Text>}
      {addresses.map(item=><View key={item.id} style={styles.card}>
        <Text style={styles.titleSmall}>{item.label||addressTypeLabels[item.type]}{item.isDefault?' • افتراضي':''}</Text>
        <Text style={styles.body}>{item.address}</Text>
        <Pressable disabled={busy} onPress={()=>router.push({pathname:'/add-address',params:{addressId:item.id}})}><Text style={styles.link}>تعديل العنوان</Text></Pressable>
        {confirm===item.id?<View style={styles.card}>
          <Text style={styles.error}>هل تريدين حذف هذا العنوان؟</Text>
          <Pressable disabled={busy} onPress={()=>void remove(item.id)}><Text style={styles.error}>تأكيد الحذف</Text></Pressable>
          <Pressable disabled={busy} onPress={()=>setConfirm(undefined)}><Text style={styles.link}>إلغاء</Text></Pressable>
        </View>:<Pressable disabled={busy} onPress={()=>setConfirm(item.id)}><Text style={styles.error}>حذف العنوان</Text></Pressable>}
      </View>)}
      <Pressable disabled={busy} onPress={()=>router.push('/add-address')} style={styles.button}><Text style={styles.buttonText}>إضافة عنوان جديد</Text></Pressable>
    </ScrollView>
  </SafeAreaView>;
}
const styles=StyleSheet.create({
  container:{flex:1,backgroundColor:'#F1FBFD'},content:{padding:22,gap:16,paddingBottom:36},
  title:{fontSize:26,fontWeight:'800',color:'#16485C',textAlign:'right'},titleSmall:{fontSize:17,fontWeight:'700',color:'#16485C',textAlign:'right'},
  body:{fontSize:15,color:'#16485C',textAlign:'right'},link:{fontSize:15,color:'#087EA4',fontWeight:'700',textAlign:'right'},error:{color:'#B91C1C',textAlign:'right'},
  card:{padding:18,gap:12,borderRadius:18,backgroundColor:'white',borderWidth:1,borderColor:'#BDE8EF'},
  button:{backgroundColor:'#087EA4',borderRadius:12,padding:14,alignItems:'center'},buttonText:{color:'white',fontWeight:'700'},
});
