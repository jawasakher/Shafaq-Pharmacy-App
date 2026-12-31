import { useCallback,useState } from 'react';
import { useFocusEffect } from 'expo-router';
export function useAdminResource<T>(load:(signal:AbortSignal)=>Promise<T>) {
  const [value,setValue]=useState<T|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(false),[version,setVersion]=useState(0);
  useFocusEffect(useCallback(()=>{const controller=new AbortController();setValue(null);setLoading(true);setError(false);
    load(controller.signal).then(result=>{if(!controller.signal.aborted)setValue(result);}).catch(()=>{if(!controller.signal.aborted)setError(true);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>{controller.abort();setValue(null);};
  },[load,version]));
  return {value,loading,error,refresh:()=>setVersion(v=>v+1)};
}
