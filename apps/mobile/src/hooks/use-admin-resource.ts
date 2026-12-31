import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';

type Loader<T> = (signal: AbortSignal) => Promise<T>;
type Result<T> = { source: Loader<T>; value: T | null; loading: boolean; error: boolean };
/** Data belongs to a specific loader/page/filter. Never render rows from a
 * previous operation section as actionable rows of the newly selected section. */
export function useAdminResource<T>(load: Loader<T>) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const [version, setVersion] = useState(0);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    setResult({source: load, value: null, loading: true, error: false});
    load(controller.signal).then(result => {
      if (!controller.signal.aborted) setResult({source: load,value:result,loading:false,error:false});
    }).catch(() => {
      if (!controller.signal.aborted) setResult({source:load,value:null,loading:false,error:true});
    });
    return () => { controller.abort(); setResult(null); };
  }, [load, version]));
  const current = result?.source === load ? result : null;
  return {value: current?.value ?? null, loading: current?.loading ?? true, error: current?.error ?? false, refresh:()=>setVersion(v=>v+1)};
}
