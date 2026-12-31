import { useCallback, useRef, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';

import { PrimaryButton } from '@/components/ui/primary-button';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { apiRequest } from '@/services/api-client';

type DeliveryOffer = {
  id: string;
  deliveryId: string;
  status: string;
  delivery: {
    pickupAddress: string;
    order: {
      id: string;
    };
  };
};

export default function DeliveryTasksScreen() {
  const [offers, setOffers] = useState<DeliveryOffer[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const requestId=useRef(0);
  const fetchOffers = useCallback(async () => {
    const request=++requestId.current;
    try {
      setLoading(true);
      setErrorText(null);
      const res = await apiRequest<{
        success: boolean;
        data: DeliveryOffer[];
      }>('/driver/offers');

      if (requestId.current===request && res.success && Array.isArray(res.data)) {
        setOffers(res.data);
      }
    } catch {
      if (requestId.current!==request)return;
      setOffers([]);
      setErrorText("تعذر تحميل عروض التوصيل حاول مجدداً");
    } finally {
      if(requestId.current===request)setLoading(false);
    }
  },[]);

  useFocusEffect(
    useCallback(() => {
      void fetchOffers();
      return()=>{++requestId.current;setOffers([]);};
    }, [fetchOffers])
  );

  const handleAcceptOffer = async (offerId: string) => {
    try {
      setActionId(offerId);
      const res = await apiRequest<{ success: boolean }>(`/driver/offers/${offerId}/accept`, { method: 'POST' });

      if (res.success) {
        Alert.alert('نجاح', 'تم قبول طلب التوصيل بنجاح');
        await fetchOffers();
        router.push('/(delivery)/active');
      }
    } catch (error: any) {
      await fetchOffers();
      setErrorText(error.message || 'فشل قبول طلب التوصيل');
    } finally {
      setActionId(null);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl refreshing={loading} onRefresh={fetchOffers} />
          }
        >
          <View style={styles.header}>
            <ThemedText style={styles.title}>مهام التوصيل المتاحة</ThemedText>
            <ThemedText style={styles.subtitle}>استقبال وقبول عروض التوصيل المتاحة</ThemedText>
          </View>

          <PrimaryButton title={loading ? "جاري تحميل العروض" : "تحديث العروض"} disabled={loading || actionId!==null} onPress={fetchOffers}/>
          {errorText ? <ThemedText>{errorText}</ThemedText> : offers.length === 0 ? (
            <ShafaqCard variant="elevated" style={styles.card}>
              <ThemedText style={styles.cardTitle}>لا توجد مهام جديدة حالياً</ThemedText>
              <ThemedText style={styles.cardDesc}>
                ستظهر هنا طلبات التوصيل الجاهزة للاستلام عند إرسال عروض جديدة لك
              </ThemedText>
            </ShafaqCard>
          ) : (
            <View style={styles.offersList}>
              {offers.map((item) => (
                <ShafaqCard key={item.id} variant="elevated" style={styles.offerCard}>
                  <View style={styles.offerHeader}>
                    <ThemedText style={styles.orderBadge}>طلب #{item.delivery.order.id.slice(0, 8)}</ThemedText>
                  </View>

                  <View style={styles.routeContainer}>
                    <ThemedText style={styles.routeLabel}>من: {item.delivery.pickupAddress}</ThemedText>
                    <ThemedText style={styles.routeLabel}>تظهر تفاصيل الوجهة والأجرة بعد القبول</ThemedText>
                  </View>

                  <PrimaryButton
                    title={actionId === item.id ? 'جاري القبول...' : 'قبول التوصيل'}
                    onPress={() => handleAcceptOffer(item.id)}
                    disabled={actionId !== null}
                  />
                </ShafaqCard>
              ))}
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F4FCFE',
  },
  safeArea: {
    flex: 1,
  },
  scrollContent: {
    padding: 24,
  },
  header: {
    marginBottom: 24,
    alignItems: 'flex-end',
  },
  title: {
    fontSize: 24,
    fontWeight: '900',
    color: '#16485C',
    textAlign: 'right',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 14,
    color: '#688795',
    textAlign: 'right',
  },
  card: {
    borderColor: '#D9EEF4',
    alignItems: 'center',
    paddingVertical: 36,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 8,
    color: '#16485C',
    textAlign: 'center',
  },
  cardDesc: {
    fontSize: 14,
    color: '#688795',
    lineHeight: 22,
    textAlign: 'center',
  },
  offersList: {
    gap: 16,
  },
  offerCard: {
    borderColor: '#BDE8EF',
    gap: 12,
  },
  offerHeader: {
    flexDirection: 'row-reverse',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  orderBadge: {
    fontSize: 15,
    fontWeight: '800',
    color: '#16485C',
  },
  amountText: {
    fontSize: 16,
    fontWeight: '900',
    color: '#19A9CC',
  },
  routeContainer: {
    gap: 6,
    paddingVertical: 4,
  },
  routeLabel: {
    fontSize: 13,
    color: '#4B6B78',
    textAlign: 'right',
  },
});
