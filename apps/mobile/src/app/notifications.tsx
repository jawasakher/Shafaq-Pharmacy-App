
import { router, useFocusEffect } from 'expo-router';
import { useState, useCallback, useRef } from 'react';
import { apiRequest } from '@/services/api-client';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

type NotificationItem = { id:string; title:string; body:string; createdAt:string; isRead:boolean; readAt:string|null; type:string };
type Page = { items: NotificationItem[]; nextCursor: string | null };

export default function NotificationsScreen() {
  const [notifications,setNotifications]=useState<NotificationItem[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const generation=useRef(0);
  const load=useCallback(async (next?:string) => {
    const id=++generation.current;setLoading(true);setError('');
    try {
      const res=await apiRequest<{data:Page}>(`/notifications?limit=30${next ? `&cursor=${encodeURIComponent(next)}` : ''}`);
      if(generation.current!==id)return;
      setNotifications(prev=>next?[...prev,...res.data.items]:res.data.items);setCursor(res.data.nextCursor);
    } catch { if(generation.current===id)setError('تعذر تحميل الإشعارات تحقق من الاتصال'); }
    finally {if(generation.current===id)setLoading(false);}
  },[]);
  useFocusEffect(useCallback(()=>{void load();return()=>{++generation.current;setNotifications([]);setCursor(null);};},[load]));
  const markRead=async(item:NotificationItem)=>{
    if(item.isRead)return;
    const id=generation.current;
    try {const res=await apiRequest<{data:{isRead:boolean;readAt:string}}>(`/notifications/${encodeURIComponent(item.id)}/read`,{method:'PATCH'});if(generation.current===id)setNotifications(prev=>prev.map(x=>x.id===item.id?{...x,...res.data}:x));}
    catch {if(generation.current===id)setError('تعذر تأكيد قراءة الإشعار');}
  };
  return (
    <View style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => router.back()}
            activeOpacity={0.7}
          >
            <Text style={styles.backText}>‹</Text>
          </TouchableOpacity>

          <View style={styles.headerText}>
            <Text style={styles.title}>الإشعارات</Text>

            <Text style={styles.subtitle}>
              آخر التحديثات والتنبيهات الخاصة بك
            </Text>
          </View>
        </View>

        <View style={styles.list}>
          {loading && <Text style={{textAlign:'right'}}>جار تحميل الإشعارات</Text>}
          {!!error && <TouchableOpacity onPress={()=>void load()}><Text style={{textAlign:'right',color:'#A33'}}>{error} اضغط لإعادة المحاولة</Text></TouchableOpacity>}
          {!loading && !error && !notifications.length && <Text style={{textAlign:'right'}}>لا توجد إشعارات حالياً</Text>}
          {notifications.map((notification) => (
            <TouchableOpacity onPress={()=>void markRead(notification)} accessibilityRole="button"
              key={notification.id}
              style={[
                styles.notificationCard,
                !notification.isRead && styles.unreadCard,
              ]}
            >
              <View style={styles.iconContainer}>
                <Text style={styles.icon}>♧</Text>
              </View>

              <View style={styles.notificationContent}>
                <View style={styles.titleRow}>
                  <Text style={styles.notificationTitle}>
                    {notification.title}
                  </Text>

                  {!notification.isRead && (
                    <View style={styles.unreadDot} />
                  )}
                </View>

                <Text style={styles.message}>
                  {notification.body}
                </Text>

                <Text style={styles.time}>
                  {new Date(notification.createdAt).toLocaleString('ar')}
                </Text>
              </View>
            </TouchableOpacity>
          ))}
          {cursor && <TouchableOpacity onPress={()=>void load(cursor)} disabled={loading}><Text style={{textAlign:'center',padding:12}}>عرض المزيد</Text></TouchableOpacity>}
        </View>

        <View style={styles.infoCard}>
          <Text style={styles.infoTitle}>تنبيهات شَفَق</Text>

          <Text style={styles.infoText}>
            ستظهر هنا تحديثات طلباتك والاستشارات وأهم التنبيهات
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F1FBFD',
  },

  content: {
    paddingHorizontal: 20,
    paddingTop: 55,
    paddingBottom: 50,
  },

  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },

  headerText: {
    flex: 1,
    alignItems: 'flex-end',
    marginLeft: 15,
  },

  backButton: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 4,
  },

  backText: {
    fontSize: 30,
    lineHeight: 32,
    color: '#45B8CC',
  },

  title: {
    fontSize: 28,
    fontWeight: '800',
    color: '#58A6B3',
    textAlign: 'right',
  },

  subtitle: {
    marginTop: 7,
    fontSize: 14,
    color: '#7EA7AF',
    textAlign: 'right',
  },

  list: {
    marginTop: 25,
    gap: 12,
  },

  notificationCard: {
    padding: 17,
    borderRadius: 20,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'flex-start',
  },

  unreadCard: {
    backgroundColor: '#EAF9FB',
  },

  iconContainer: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: '#D7F3F7',
    justifyContent: 'center',
    alignItems: 'center',
  },

  icon: {
    fontSize: 22,
    color: '#45B8CC',
  },

  notificationContent: {
    flex: 1,
    marginLeft: 13,
  },

  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },

  notificationTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#58A6B3',
    textAlign: 'right',
  },

  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#45B8CC',
    marginLeft: 7,
  },

  message: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 20,
    color: '#6899A3',
    textAlign: 'right',
  },

  time: {
    marginTop: 7,
    fontSize: 11,
    color: '#83AAB2',
    textAlign: 'right',
  },

  infoCard: {
    marginTop: 18,
    padding: 18,
    borderRadius: 20,
    backgroundColor: '#D7F3F7',
  },

  infoTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#58A6B3',
    textAlign: 'right',
  },

  infoText: {
    marginTop: 7,
    fontSize: 13,
    lineHeight: 21,
    color: '#6899A3',
    textAlign: 'right',
  },
});

