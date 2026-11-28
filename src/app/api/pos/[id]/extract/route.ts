import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { canAccessPO } from "@/lib/access";
import { downloadPDF } from "@/lib/storage";
import { extractPOFromPDF } from "@/lib/pdf-extract";
import { logError } from "@/lib/logger";
type Context={params:Promise<{id:string}>};
export const runtime="nodejs";
export async function POST(req:NextRequest,context:Context){
 const {user,response}=await requireUser();if(response||!user)return response!;const {id}=await context.params;
 try{
  // Permission check: creator-owned, or approver with a submitted PO / prior decision action (src/lib/access.ts).
  if(!(await canAccessPO(id,user)))return NextResponse.json({error:"PO not found"},{status:404});
  const result=await db.query("SELECT pdf_path FROM purchase_orders WHERE id=$1",[id]);if(!result.rowCount||!result.rows[0].pdf_path)return NextResponse.json({error:"PDF not found"},{status:404});
  const buffer=await downloadPDF(result.rows[0].pdf_path);return NextResponse.json(await extractPOFromPDF(buffer));
 }catch(error){logError("Stored PDF extraction failed",error,req,user);return NextResponse.json({error:"Unable to extract PDF text"},{status:500});}
}

// Permission map: extraction shared-access check is line 14 (policy in src/lib/access.ts:4-15).
