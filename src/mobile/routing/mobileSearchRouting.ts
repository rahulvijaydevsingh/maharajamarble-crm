import {FULL_CRM_TARGETS} from "@/mobile/routing/handoffHelper";
import {mapDesktopPathToMobile} from "@/mobile/routing/workspacePreference";
const FALLBACK="/m/today",BASE="https://mobile-search.invalid";
export type MobileSearchDestination={kind:"mobile";path:string}|{kind:"desktop_handoff";targetCode:string};
function safeId(v:string|null){return v===null||(v.length>0&&v!=="."&&v!==".."&&!v.includes("/")&&!v.includes("\\")&&!Array.from(v).some(c=>{const n=c.charCodeAt(0);return n<32||n===127;}));}
function unsafeSegments(path:string){return path.split("/").some(s=>{let v:string;try{v=decodeURIComponent(s);}catch{return true;}return v==="."||v===".."||v.includes("/")||v.includes("\\")||Array.from(v).some(c=>{const n=c.charCodeAt(0);return n<32||n===127;});});}
export function resolveMobileSearchDestination(desktopPath:string):MobileSearchDestination{
 const fallback:MobileSearchDestination={kind:"mobile",path:FALLBACK};
 if(typeof desktopPath!=="string"||!desktopPath.startsWith("/")||desktopPath.startsWith("//")||desktopPath.includes("\\"))return fallback;
 const raw=desktopPath.split(/[?#]/,1)[0];if(unsafeSegments(raw))return fallback;
 let url:URL;try{url=new URL(desktopPath,BASE);}catch{return fallback;}
 if(url.origin!==BASE||!url.pathname.startsWith("/"))return fallback;
 const pathname=url.pathname.replace(/\/+$/,"")||"/",params=new URLSearchParams(url.search);
 const native=mapDesktopPathToMobile(pathname,url.search);
 if(!safeId(params.get("view")))return fallback;
 if(pathname==="/leads"&&params.get("archive")==="true"&&!safeId(params.get("leadId")))return fallback;
 if(pathname==="/leads"&&params.get("archive")==="true"&&params.get("leadId"))return {kind:"mobile",path:"/m/people/lead/"+encodeURIComponent(params.get("leadId") as string)};
 if(native)return {kind:"mobile",path:native};
 const entry=Object.entries(FULL_CRM_TARGETS).find(([key,target])=>key!=="workspace"&&target.path===pathname);
 if(!entry)return fallback;
 const targetCode=entry[0].replace(/[A-Z]/g,letter=>"-"+letter.toLowerCase());
 return {kind:"desktop_handoff",targetCode};
}
