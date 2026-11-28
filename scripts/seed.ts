import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { uploadPDF } from "../src/lib/storage";
const placeholderPDF=Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
async function seed(){const {db}=await import("../src/lib/db");try{
 const users=[{username:"creator1",password:"Creator@123",is_creator:true,is_approver:false},{username:"creator2",password:"Creator@123",is_creator:true,is_approver:false},{username:"approver1",password:"Approver@123",is_creator:false,is_approver:true},{username:"lead1",password:"Lead@123",is_creator:true,is_approver:true}];
 for(const u of users){const hash=await bcrypt.hash(u.password,12);await db.query(`INSERT INTO users(username,password_hash,is_creator,is_approver) VALUES($1,$2,$3,$4) ON CONFLICT(username) DO UPDATE SET password_hash=EXCLUDED.password_hash,is_creator=EXCLUDED.is_creator,is_approver=EXCLUDED.is_approver`,[u.username,hash,u.is_creator,u.is_approver]);}
 const ids=await db.query("SELECT id,username FROM users WHERE username=ANY($1)",[users.map(x=>x.username)]);const byName=Object.fromEntries(ids.rows.map((x:any)=>[x.username,Number(x.id)]));
 const samples=[
  {no:"SEED-PO-001",date:"2026-11-15",vendor:"ABC Stationery Pvt Ltd",total:25420000,creator:"creator1",status:"APPROVED",items:[["ST-001","A4 copier paper cartons",10,1250000],["ST-002","Blue ballpoint pens",20,125000],["ST-003","Office files",50,60000],["ST-004","Printer toner cartridges",4,1200000],["ST-005","Binding supplies",10,262000]]},
  {no:"SEED-PO-002",date:"2026-11-18",vendor:"Northstar Components",total:14250000,creator:"creator2",status:"SUBMITTED",items:[["EL-001","Industrial relays",15,500000],["EL-002","Copper wire rolls",10,675000]]},
  {no:"SEED-PO-003",date:"2026-11-20",vendor:"XYZ Cosmetics LLP",total:9500000,creator:"creator1",status:"REJECTED",items:[["CS-001","Glass jars",100,45000],["CS-002","Printed labels",500,10000]]},
  {no:"SEED-PO-004",date:"2026-11-21",vendor:"Metro Packaging",total:7800000,creator:"creator2",status:"DRAFT",items:[["PK-001","Corrugated boxes",200,25000],["PK-002","Bubble wrap rolls",20,140000]]},
  {no:"SEED-PO-005",date:"2026-11-22",vendor:"Delta Safety Supplies",total:3200000,creator:"creator1",status:"APPROVED",items:[["SF-001","Safety helmets",40,80000]]},
  {no:"SEED-PO-006",date:"2026-11-23",vendor:"Orchid IT Services",total:16500000,creator:"creator2",status:"DRAFT",items:[["IT-001","Wireless keyboards",30,250000],["IT-002","USB-C docks",15,600000]]}
 ];
 for(const x of samples){const exists=await db.query("SELECT id FROM purchase_orders WHERE po_number=$1",[x.no]);if(exists.rowCount)continue;const inserted=await db.query(`INSERT INTO purchase_orders(po_number,po_date,vendor_name,total_paise,creator_id,status,extraction_method) VALUES($1,$2,$3,$4,$5,$6,'manual') RETURNING id`,[x.no,x.date,x.vendor,x.total,byName[x.creator],x.status]);const id=inserted.rows[0].id;for(const it of x.items)await db.query("INSERT INTO po_line_items(po_id,sku,description,qty,unit_price_paise,line_total_paise) VALUES($1,$2,$3,$4,$5,$6)",[id,it[0],it[1],it[2],it[3],Number(it[2])*Number(it[3])]);
  if(process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY){const path=`${id}/${randomUUID()}.pdf`;try{await uploadPDF(path,placeholderPDF);await db.query("UPDATE purchase_orders SET pdf_path=$1 WHERE id=$2",[path,id]);}catch(e){console.warn("Skipping sample PDF upload:",e instanceof Error?e.message:"storage unavailable");}}
  if(x.status==="SUBMITTED")await db.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,'SUBMIT','Seeded submission')",[id,byName[x.creator]]);
  if(x.status==="REJECTED"){await db.query("UPDATE purchase_orders SET reject_reason='Please correct the line totals' WHERE id=$1",[id]);await db.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,'SUBMIT','Seeded submission'),($1,$3,'REJECT','Please correct the line totals')",[id,byName[x.creator],byName.approver1]);}
  if(x.status==="APPROVED"){await db.query("INSERT INTO po_actions(po_id,actor_id,action,remark) VALUES($1,$2,'SUBMIT','Seeded submission'),($1,$3,'APPROVE','Approved')",[id,byName[x.creator],byName.approver1]);}
 }
 console.log("Seeded users and sample POs");
 }finally{await db.end();}}
seed().catch(e=>{console.error("Seed failed:",e instanceof Error?e.message:"unknown error");process.exitCode=1;});
