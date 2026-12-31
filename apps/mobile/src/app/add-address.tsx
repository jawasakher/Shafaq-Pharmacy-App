import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Location from 'expo-location';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { listAddresses, saveAddress, addressTypeLabels, type AddressType } from '@/services/addresses';
import { readAccountRecord, writeAccountRecord } from '@/lib/account-storage';

export default function AddAddressScreen() {
  const { addressId } = useLocalSearchParams<{addressId?:string}>();
  const [type,setType] = useState<AddressType>('HOME');
  const [label,setLabel] = useState('');
  const [address,setAddress] = useState('');
  const [latitude,setLatitude] = useState('');
  const [longitude,setLongitude] = useState('');
  const [isDefault,setDefault] = useState(false);
  const [loading,setLoading] = useState(Boolean(addressId));
  const [editable,setEditable] = useState(!addressId);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const current = useRef(false);

  useFocusEffect(useCallback(() => {
    let active=true;
    if (addressId) {
      setLoading(true); setEditable(false); setError('');
      void listAddresses().then(items => {
        if (!active) return;
        const item=items.find(a => a.id===addressId);
        if (!item) {setError('العنوان غير متاح');return;}
        setType(item.type);setLabel(item.label??'');setAddress(item.address);
        setLatitude(String(item.latitude));setLongitude(String(item.longitude));setDefault(item.isDefault);
        setEditable(true);
      }).catch(() => {if(active)setError('تعذر تحميل بيانات العنوان');}).finally(() => {if(active)setLoading(false);});
    }
    return ()=>{active=false;};
  },[addressId]));

  const chooseLocation = async () => {
    if(current.current)return;current.current=true;setBusy(true);setError('');
    try {
      const privacy=await readAccountRecord<{location:boolean;notifications:boolean}>('privacy');
      if(privacy && !privacy.location) {setError('مشاركة الموقع متوقفة أدخلي الإحداثيات الفعلية يدوياً أو فعّليها من إعدادات الخصوصية');return;}
      const permission=await Location.requestForegroundPermissionsAsync();
      if(permission.status!=='granted') {setError('إذن الموقع غير متاح أدخلي الإحداثيات الفعلية يدوياً');return;}
      const position=await Location.getCurrentPositionAsync({accuracy:Location.Accuracy.High});
      await writeAccountRecord('privacy',{location:true,notifications:Boolean(privacy?.notifications)});
      setLatitude(String(position.coords.latitude));setLongitude(String(position.coords.longitude));
    } catch {setError('تعذر تحديد الموقع أدخلي الإحداثيات الفعلية يدوياً');}
    finally {current.current=false;setBusy(false);}
  };
  const submit=async()=>{
    if(current.current||!editable)return;
    const lat=Number(latitude),lon=Number(longitude);
    if(!address.trim()||address.length>500||label.length>100||!latitude.trim()||!longitude.trim()||
      !Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180) {
      setError('أدخلي عنواناً وإحداثيات فعلية صالحة قبل الحفظ');return;
    }
    current.current=true;setBusy(true);setError('');
    try {await saveAddress({type,label:label.trim(),address:address.trim(),latitude:lat,longitude:lon,isDefault},addressId);router.back();}
    catch {setError('تعذر حفظ العنوان تحققي من الاتصال ثم أعيدي المحاولة');}
    finally {current.current=false;setBusy(false);}
  };
  return <SafeAreaView style={styles.container}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Pressable onPress={()=>router.back()} disabled={busy}><Text style={styles.link}>العودة إلى عناويني</Text></Pressable>
      <Text style={styles.title}>{addressId?'تعديل العنوان':'إضافة عنوان جديد'}</Text>
      {loading&&<Text style={styles.body}>جارٍ تحميل العنوان</Text>}
      {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {editable&&<View style={styles.card}>
        <Text style={styles.body}>نوع العنوان</Text>
        <View style={styles.row}>{(['HOME','WORK','OTHER'] as AddressType[]).map(value=><Pressable key={value} disabled={busy} onPress={()=>setType(value)} style={[styles.chip,type===value&&styles.selected]}><Text style={styles.body}>{addressTypeLabels[value]}</Text></Pressable>)}</View>
        <Text style={styles.body}>تسمية العنوان اختيارياً</Text>
        <TextInput value={label} maxLength={100} onChangeText={setLabel} editable={!busy} style={styles.input} placeholder="مثال منزل العائلة"/>
        <Text style={styles.body}>عنوان التوصيل بالتفصيل</Text>
        <TextInput value={address} maxLength={500} onChangeText={setAddress} editable={!busy} multiline style={styles.input} placeholder="اسم الشارع ورقم البناء والطابق"/>
        <Pressable style={styles.chip} disabled={busy} onPress={()=>void chooseLocation()}><Text style={styles.link}>تحديد موقعي الفعلي</Text></Pressable>
        <Text style={styles.body}>أو أدخلي إحداثيات موقع التسليم الفعلية من الخريطة</Text>
        <TextInput accessibilityLabel="خط العرض" value={latitude} onChangeText={setLatitude} editable={!busy} style={styles.input} placeholder="خط العرض"/>
        <TextInput accessibilityLabel="خط الطول" value={longitude} onChangeText={setLongitude} editable={!busy} style={styles.input} placeholder="خط الطول"/>
        <Pressable accessibilityRole="checkbox" accessibilityState={{checked:isDefault}} disabled={busy} onPress={()=>setDefault(v=>!v)}><Text style={styles.body}>{isDefault?'☑':'☐'} تعيين عنوان افتراضي</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={busy} style={styles.button} onPress={()=>void submit()}><Text style={styles.buttonText}>{busy?'جارٍ التنفيذ':'حفظ العنوان'}</Text></Pressable>
      </View>}
    </ScrollView>
  </SafeAreaView>;
}

const styles=StyleSheet.create({
  container:{flex:1,backgroundColor:'#F1FBFD'},content:{padding:22,gap:16,paddingBottom:36},
  title:{fontSize:26,fontWeight:'800',color:'#16485C',textAlign:'right'},body:{fontSize:15,color:'#16485C',textAlign:'right'},
  link:{fontSize:15,color:'#087EA4',fontWeight:'700',textAlign:'right'},error:{color:'#B91C1C',textAlign:'right'},
  card:{padding:18,gap:12,borderRadius:18,backgroundColor:'white',borderWidth:1,borderColor:'#BDE8EF'},
  input:{borderWidth:1,borderColor:'#BDE8EF',borderRadius:12,padding:12,textAlign:'right',color:'#16485C'},
  row:{flexDirection:'row-reverse',gap:6,flexWrap:'wrap'},chip:{padding:10,borderWidth:1,borderColor:'#BDE8EF',borderRadius:10},selected:{backgroundColor:'#DDF7FC',borderColor:'#087EA4'},
  button:{backgroundColor:'#087EA4',borderRadius:12,padding:14,alignItems:'center'},buttonText:{color:'white',fontWeight:'700'},
});
