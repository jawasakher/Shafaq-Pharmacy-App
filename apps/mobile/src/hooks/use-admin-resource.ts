import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

type Loader<T> = (signal: AbortSignal) => Promise<T>;
type Result<T> = { source: Loader<T>; value: T | null; loading: boolean; error: boolean };
/** Data belongs to a specific loader/page/filter. Explicit refresh invokes the
 * actual request and aborts any earlier one, not a dependency-only counter. */
export function useAdminResource<T>(load: Loader<T>) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const latest = useRef<AbortController | null>(null);
  const focused = useRef(false);
  const refresh = useCallback(() => {
    if (!focused.current) return;
    latest.current?.abort();
    const controller = new AbortController(); latest.current = controller;
    setResult({source: load, value: null, loading: true, error: false});
    load(controller.signal).then(result => {
      if (!controller.signal.aborted) setResult({source: load,value:result,loading:false,error:false});
    }).catch(() => {
      if (!controller.signal.aborted) setResult({source:load,value:null,loading:false,error:true});
    });
  }, [load]);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    refresh();
    return () => { focused.current = false; latest.current?.abort(); setResult(null); };
  }, [refresh]));
  const current = result?.source === load ? result : null;
  return {value: current?.value ?? null, loading: current?.loading ?? true, error: current?.error ?? false, refresh};
}
