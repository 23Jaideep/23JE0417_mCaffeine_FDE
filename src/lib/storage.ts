function getConfig(){
 const raw=process.env.SUPABASE_URL;const key=process.env.SUPABASE_SERVICE_ROLE_KEY;const bucket=process.env.SUPABASE_STORAGE_BUCKET||"po-pdfs";
 if(!raw||!key)throw new Error("Supabase storage is not configured");
 const base=raw.replace(/\/rest\/v1\/?$/i,"").replace(/\/$/,"");
 return {base,key,bucket};
}
function headers(key:string,extra:Record<string,string>={}){return {apikey:key,Authorization:`Bearer ${key}`,...extra};}
export async function uploadPDF(path:string,file:Buffer){const {base,key,bucket}=getConfig();const r=await fetch(`${base}/storage/v1/object/${bucket}/${path}`,{method:"POST",headers:headers(key,{"Content-Type":"application/pdf","x-upsert":"false"}),body:new Uint8Array(file)});if(!r.ok)throw new Error(`Storage upload failed (${r.status})`);}
export async function createSignedPDFUrl(path:string){const {base,key,bucket}=getConfig();const r=await fetch(`${base}/storage/v1/object/sign/${bucket}/${path}`,{method:"POST",headers:headers(key,{"Content-Type":"application/json"}),body:JSON.stringify({expiresIn:300})});if(!r.ok)throw new Error(`Signed URL request failed (${r.status})`);const data=await r.json();return `${base}/storage/v1${data.signedURL}`;}
export async function downloadPDF(path:string){const {base,key,bucket}=getConfig();const r=await fetch(`${base}/storage/v1/object/${bucket}/${path}`,{headers:headers(key)});if(!r.ok)throw new Error(`PDF download failed (${r.status})`);return Buffer.from(await r.arrayBuffer());}
