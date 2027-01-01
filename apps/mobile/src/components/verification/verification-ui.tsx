import { StyleSheet,View } from 'react-native';
import { ThemedText } from '@/components/themed-text';
import { verificationKinds,verificationStatuses,type VerificationSummary,type VerificationRecord } from '@/services/verification-contract';
export const verificationUi=StyleSheet.create({container:{flex:1,backgroundColor:'#F1FBFD'},content:{padding:20,paddingBottom:40,gap:14},title:{fontSize:24,fontWeight:'800',color:'#16485C',textAlign:'right'},heading:{fontSize:17,fontWeight:'700',color:'#16485C',textAlign:'right'},body:{fontSize:14,color:'#527F8C',textAlign:'right'},warning:{fontSize:14,color:'#854D0E',backgroundColor:'#FFF4DB',padding:12,borderRadius:8,textAlign:'right',lineHeight:22},error:{color:'#B91C1C',textAlign:'right'},card:{gap:10},option:{padding:10,borderRadius:12,borderWidth:1,borderColor:'#BDE8EF',backgroundColor:'#fff'},selected:{borderColor:'#19A9CC',backgroundColor:'#D7F3F7'},options:{flexDirection:'row-reverse',flexWrap:'wrap',gap:6},link:{padding:10,color:'#087EA4',textAlign:'center',fontWeight:'700'}});
export function VerificationWarning({test}:{test:boolean}){return <ThemedText style={verificationUi.warning}>{test?'بيئة اختبار فقط لا تعني هذه السجلات اعتماداً رسمياً ولا تمثل رخصاً حقيقية لا ترفعي وثائق أو أرقام تراخيص أو بيانات شخصية':'التحقق الرسمي غير متاح حالياً إلى حين اعتماد الجهة المختصة ومصدر تراخيص موثوق لا ترسلي وثائق أو بيانات حقيقية'}</ThemedText>;}
export function VerificationSummaryView({record}:{record:VerificationSummary}){return <View style={{gap:6}}>
 <ThemedText style={verificationUi.heading}>{verificationKinds[record.kind]}</ThemedText>
 <ThemedText style={verificationUi.body}>الصيدلية {record.pharmacyName??`#${record.pharmacyId.slice(0,8)}`}</ThemedText>
 <ThemedText style={verificationUi.body}>حالة القرار {verificationStatuses[record.status]} · الحالة الفعلية {verificationStatuses[record.effectiveStatus]}</ThemedText>
 <ThemedText style={verificationUi.body}>انتهاء الصلاحية {new Date(record.expiresAt).toLocaleString('ar')}</ThemedText>
 <ThemedText style={verificationUi.body}>رقم المراجعة {record.version}</ThemedText>
 </View>;}
export function VerificationDetailView({record}:{record:VerificationRecord}){return <View style={{gap:6}}><VerificationSummaryView record={record}/>
 <ThemedText style={verificationUi.body}>مرجع الاختبار {record.sourceReference}</ThemedText><ThemedText style={verificationUi.body}>إصدار المرجع {record.sourceVersion}</ThemedText>
 {record.kind==='PROFESSIONAL'&&record.subjectUserId&&<ThemedText style={verificationUi.body}>صاحب الطلب المهني #{record.subjectUserId.slice(0,8)}</ThemedText>}
 {record.reviewedAt&&<ThemedText style={verificationUi.body}>تاريخ المراجعة {new Date(record.reviewedAt).toLocaleString('ar')}{record.reviewedById?` · المشرف #${record.reviewedById.slice(0,8)}`:''}</ThemedText>}
 {record.revokedAt&&<ThemedText style={verificationUi.body}>تاريخ الإلغاء {new Date(record.revokedAt).toLocaleString('ar')}{record.revokedById?` · المشرف #${record.revokedById.slice(0,8)}`:''}</ThemedText>}
 <ThemedText style={verificationUi.body}>آخر تحديث {new Date(record.updatedAt).toLocaleString('ar')}</ThemedText>
 </View>;}
