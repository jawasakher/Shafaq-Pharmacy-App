import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedView } from '@/components/themed-view';
import { SupportPanel } from '@/components/support/support-panel';
export default function AdminSupportScreen(){return <ThemedView style={styles.container}><SafeAreaView style={styles.container}><ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"><SupportPanel admin/></ScrollView></SafeAreaView></ThemedView>;}
const styles=StyleSheet.create({container:{flex:1,backgroundColor:'#F1FBFD'},content:{padding:20,paddingBottom:40}});
