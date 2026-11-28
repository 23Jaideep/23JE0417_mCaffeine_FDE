import { NextRequest,NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logError } from "@/lib/logger";
export async function GET(req:NextRequest){
 try{
  await db.query("SELECT 1");let storage="not_configured";
  if(process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY&&process.env.SUPABASE_STORAGE_BUCKET){try{const base=process.env.SUPABASE_URL.replace(/\/rest\/v1\/?$/i,"").replace(/\/$/,"");const r=await fetch(`${base}/storage/v1/bucket/${process.env.SUPABASE_STORAGE_BUCKET}`,{headers:{apikey:process.env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`},signal:AbortSignal.timeout(3000)});storage=r.ok?"connected":"unavailable";}catch{storage="unavailable";}}
  return NextResponse.json({status:"ok",database:"connected",storage});
 }catch(error){logError("Health check failed",error,req);return NextResponse.json({status:"error",database:"unavailable"},{status:503});}
}
