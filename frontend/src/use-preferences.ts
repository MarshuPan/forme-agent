import { useEffect, useRef, useState } from 'react';
import { ApiError, newKey, type WorkbenchClient } from './api/client.ts';
import type { Preferences, PreferenceChange, PreferenceCommand } from './preferences.ts';

type State={account:string|null;busy:boolean;view?:Preferences;error?:string;pending?:PreferenceCommand};
export type PreferenceControls=ReturnType<typeof usePreferences>;

export function usePreferences(api:WorkbenchClient, account:string|null) {
  const [state,setState]=useState<State>({account:null,busy:false});
  const request=useRef(0);
  const view=state.account===account?state.view:undefined;
  async function sync(command?:PreferenceCommand) {
    if (!account) return;
    const id=++request.current;
    setState({account,busy:true,view,pending:command});
    try {
      const fresh=await api.preferences(command);
      if(id===request.current)setState({account,busy:false,view:fresh});
    } catch(error) {
      if(id!==request.current)return;
      if (command && error instanceof ApiError && error.status===409) {
        const fresh=await api.preferences().catch(()=>undefined);
        if(id===request.current)setState({account,busy:false,view:fresh,
          error:fresh?'其他页面已更新偏好，请重新选择。':'偏好有变化，请重新读取。'});
        return;
      }
      const rejected=error instanceof ApiError && error.status>=400 && error.status<500;
      setState({account,busy:false,view,pending:rejected?undefined:command,
        error:!command?'对话偏好暂不可读。':rejected?'偏好未保存，请检查选择或标记数量。':'保存结果待核实。'});
    }
  }
  useEffect(()=>{
    if(account)void sync();
    else setState({account:null,busy:false});
    return ()=>{request.current++;};
  },[api,account]);
  const locked=!view||state.busy||!!state.pending;
  return {view,locked,busy:state.busy,error:state.account===account?state.error:undefined,
    retry:()=>{if(!state.busy&&state.account===account)void sync(state.pending);},
    change:(change:PreferenceChange)=>{
      if(!locked)void sync({schema_version:1,revision:view.revision,command:newKey('pref'),change});
    }};
}
