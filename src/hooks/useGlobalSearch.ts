import { useDeferredValue, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
export type SearchResultType="lead"|"customer"|"professional"|"task"|"quotation";
export interface SearchResult{id:string;type:SearchResultType;name:string;secondary:string;url:string;}
export interface UseGlobalSearchOptions{enabled?:boolean;deferQuery?:boolean;includeQuotations?:boolean;}
export interface GlobalSearchResponse{results:SearchResult[];hadError:boolean;}
export const GLOBAL_SEARCH_DEBOUNCE_MS=300;
export function shouldRunGlobalSearch(enabled:boolean,query:string):boolean{return enabled&&query.trim().length>=2;}
export function resolveGlobalSearchViewState(enabled:boolean,query:string,isSearching:boolean,resultCount:number){
 const shouldSearch=shouldRunGlobalSearch(enabled,query);
 return {shouldSearch,isSearching:shouldSearch?true:false,showNoResults:shouldSearch&&!isSearching&&resultCount===0};
}
export async function performGlobalSearch(query:string,enabled=true,includeQuotations=true):Promise<GlobalSearchResponse>{
 const trimmed=query.trim();if(!shouldRunGlobalSearch(enabled,trimmed))return {results:[],hadError:false};
 const results:SearchResult[]=[];const escaped=trimmed.replace(/[\\"]/g,'\\$&');const pattern='"%'+escaped+'%"';
 const filter=(...fields:string[])=>fields.map(field=>field+".ilike."+pattern).join(",");
 try{
  const requests: PromiseLike<any>[]=[
   supabase.from("leads").select("id, name, phone, alternate_phone, email, status, address, site_location, construction_stage, firm_name, notes").or(filter("name","phone","alternate_phone","email","address","site_location","firm_name","construction_stage","notes")).limit(5),
   supabase.from("customers").select("id, name, phone, alternate_phone, email, address, company_name, notes").or(filter("name","phone","alternate_phone","email","address","company_name","notes")).limit(5),
   supabase.from("professionals").select("id, name, phone, alternate_phone, email, firm_name, address, notes").or(filter("name","phone","alternate_phone","email","firm_name","address","notes")).limit(5),
   supabase.from("tasks").select("id, title, description, status, assigned_to, completion_notes, reschedule_reason").or(filter("title","description","completion_notes","reschedule_reason")).limit(5)
  ];
  if(includeQuotations)requests.push(supabase.from("quotations").select("id, quotation_number, client_name, status").or(filter("quotation_number","client_name")).limit(5));
  const responses=await Promise.all(requests);const hadError=responses.some((response:any)=>Boolean(response?.error));
  const [leads,customers,professionals,tasks,quotations]=responses as any[];
  leads?.data?.forEach((r:any)=>results.push({id:r.id,type:"lead",name:r.name,secondary:r.phone||r.email||"",url:r.status==="lost"?"/leads?archive=true&leadId="+r.id:"/leads?view="+r.id}));
  customers?.data?.forEach((r:any)=>results.push({id:r.id,type:"customer",name:r.name,secondary:r.phone||r.email||"",url:"/customers?view="+r.id}));
  professionals?.data?.forEach((r:any)=>results.push({id:r.id,type:"professional",name:r.name,secondary:r.firm_name||r.phone||"",url:"/professionals?view="+r.id}));
  tasks?.data?.forEach((r:any)=>results.push({id:r.id,type:"task",name:r.title,secondary:r.status||"",url:"/tasks?view="+r.id}));
  quotations?.data?.forEach((r:any)=>results.push({id:r.id,type:"quotation",name:r.quotation_number,secondary:r.client_name||"",url:"/quotations?view="+r.id}));
  return {results,hadError};
 }catch(error){console.error("Search error:",error);return {results,hadError:true};}
}
export function useGlobalSearch(options:UseGlobalSearchOptions={}){
 const {enabled=true,deferQuery=false,includeQuotations=true}=options;
 const [searchQuery,setSearchQuery]=useState("");const [searchResults,setSearchResults]=useState<SearchResult[]>([]);
 const [isSearching,setIsSearching]=useState(false);const [searchError,setSearchError]=useState(false);const [retryToken,setRetryToken]=useState(0);
 const [searchOpen,setSearchOpen]=useState(false);const [selectedIndex,setSelectedIndex]=useState(-1);
 const deferredQuery=useDeferredValue(searchQuery);const activeQuery=deferQuery?deferredQuery:searchQuery;
 useEffect(()=>{
  const pendingState=resolveGlobalSearchViewState(enabled,activeQuery,false,0);
  if(!pendingState.shouldSearch){setSearchResults([]);setSearchOpen(false);setSelectedIndex(-1);setIsSearching(false);setSearchError(false);return;}
  let cancelled=false;setIsSearching(pendingState.isSearching);setSearchError(false);
  const timer=setTimeout(()=>{void performGlobalSearch(activeQuery,enabled,includeQuotations).then(({results,hadError})=>{
   if(cancelled)return;setSearchResults(results);setSearchOpen(results.length>0);setSelectedIndex(-1);setSearchError(hadError);setIsSearching(false);
  });},GLOBAL_SEARCH_DEBOUNCE_MS);
  return ()=>{cancelled=true;clearTimeout(timer);setIsSearching(false);};
 },[activeQuery,enabled,includeQuotations,retryToken]);
 return {searchQuery,setSearchQuery,searchResults,isSearching,searchError,retrySearch:()=>setRetryToken(n=>n+1),searchOpen,setSearchOpen,selectedIndex,setSelectedIndex};
}
