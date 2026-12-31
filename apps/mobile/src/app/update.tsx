import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Constants from 'expo-constants';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BrandEmblem } from '@/components/ui/brand-logo';
import { fetchVerifiedRelease } from '@/lib/updater';

export default function UpdateScreen(){
  const [release,setRelease]=useState<Awaited<ReturnType<typeof fetchVerifiedRelease>>>(null);
  const [loading,setLoading]=useState(true);const [error,setError]=useState(false);const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let active=true;
    void fetchVerifiedRelease().then(value=>{if(active)setRelease(value);}).catch(()=>{if(active)setError(true);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[retry]);
  return <ThemedView style={styles.container}><SafeAreaView style={styles.container}><ScrollView contentContainerStyle={styles.content}>
    <BrandEmblem size={64} color="#19A9CC"/>
    <ThemedText style={styles.title}>تحديث تطبيق شَفَق</ThemedText>
    <ThemedText style={styles.text}>الإصدار الحالي {Constants.expoConfig?.version ?? 'غير محدد'}</ThemedText>
    {loading?<ActivityIndicator color="#19A9CC"/>:null}
    {error?<><ThemedText style={styles.text}>تعذر التحقق من بيانات الإصدار لا يمكن اعتماد التحديث</ThemedText><Pressable style={styles.button} onPress={()=>{setLoading(true);setError(false);setRetry(v=>v+1);}}><ThemedText style={styles.buttonText}>إعادة التحقق</ThemedText></Pressable></>:null}
    {release&&<View style={styles.card}><ThemedText style={styles.title}>الإصدار المتحقق من بياناته {release.availableVersion}</ThemedText><ThemedText style={styles.text}>{release.releaseNotes}</ThemedText><ThemedText style={styles.text}>{release.hasUpdate?'يتوفر إصدار أحدث':'لا يوجد إصدار أحدث'}</ThemedText></View>}
    <View style={styles.card}><ThemedText style={styles.title}>التثبيت من داخل التطبيق متوقف للأمان</ThemedText><ThemedText style={styles.text}>لن يتم تنزيل أو تثبيت ملف APK حتى تتوفر آلية موثوقة للتحقق من البصمة وهوية التطبيق وشهادة التوقيع على الجهاز</ThemedText></View>
    <Pressable onPress={()=>router.back()} style={styles.button}><ThemedText style={styles.buttonText}>عودة</ThemedText></Pressable>
  </ScrollView></SafeAreaView></ThemedView>;
}
const styles=StyleSheet.create({container:{flex:1,backgroundColor:'#F1FBFD'},content:{padding:24,gap:20,alignItems:'center'},title:{fontSize:20,fontWeight:'800',color:'#16485C',textAlign:'right'},text:{fontSize:15,color:'#527F8C',textAlign:'right'},card:{width:'100%',padding:20,borderRadius:18,backgroundColor:'#fff',borderColor:'#BDE8EF',borderWidth:1,gap:9},button:{minHeight:48,width:'100%',borderRadius:18,backgroundColor:'#087EA4',alignItems:'center',justifyContent:'center'},buttonText:{color:'#fff',fontWeight:'700'}});
