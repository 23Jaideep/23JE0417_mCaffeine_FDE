import { NextRequest,NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { canAccessPO } from "@/lib/access";
import { uploadPDF,createSignedPDFUrl } from "@/lib/storage";
import { logError } from "@/lib/logger";
type Context={params:Promise<{id:string}>};
export async function POST(req:NextRequest,context:Context){
 const {user,response}=await requireUser();if(response||!user)return response!;if(!user.is_creator)return NextResponse.json({error:"Creator access required"},{status:403});const {id}=await context.params;
 try{
  const po=await db.query("SELECT * FROM purchase_orders WHERE id=$1 AND creator_id=$2",[id,user.id]);if(!po.rowCount)return NextResponse.json({error:"PO not found"},{status:404});
  if(!["DRAFT","REJECTED"].includes(po.rows[0].status))return NextResponse.json({error:"PDF can only be changed for draft or rejected POs"},{status:409});
  const form=await req.formData();const file=form.get("file");if(!(file instanceof File))return NextResponse.json({error:"PDF file is required"},{status:400});if(file.size<1||file.size>5*1024*1024)return NextResponse.json({error:"PDF must be between 1 byte and 5 MB"},{status:400});
  const buffer=Buffer.from(await file.arrayBuffer());if(buffer.subarray(0,5).toString()!=="%PDF-")return NextResponse.json({error:"Invalid PDF file"},{status:400});
  const path=`${id}/${randomUUID()}.pdf`;await uploadPDF(path,buffer);await db.query("UPDATE purchase_orders SET pdf_path=$1,updated_at=NOW() WHERE id=$2",[path,id]);return NextResponse.json({success:true,pdf_path:path});
 }catch(error){logError("PDF upload failed",error,req,user);return NextResponse.json({error:"Unable to upload PDF"},{status:500});}
}
export async function GET(req:NextRequest,context:Context){
 const {user,response}=await requireUser();if(response||!user)return response!;const {id}=await context.params;
 try{
  // Permission check: creator-owned, or approver with a submitted PO / prior decision action (src/lib/access.ts).
  if(!(await canAccessPO(id,user)))return NextResponse.json({error:"PDF not found"},{status:404});
  const result=await db.query("SELECT pdf_path FROM purchase_orders WHERE id=$1",[id]);if(!result.rowCount||!result.rows[0].pdf_path)return NextResponse.json({error:"PDF not found"},{status:404});
  const url=await createSignedPDFUrl(result.rows[0].pdf_path);return NextResponse.json({url,expires_in_seconds:300});
 }catch(error){logError("Signed PDF URL failed",error,req,user);return NextResponse.json({error:"Unable to access PDF"},{status:500});}
}

// Permission map: upload creator-role guard is line 10 and owner filter is line 12; download shared-access check is line 23 (policy in src/lib/access.ts:4-15).
