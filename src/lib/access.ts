import { db } from "@/lib/db";
import type { User } from "@/lib/auth";

// Permission rule: creators can read only their own POs; approvers can read SUBMITTED POs and POs on which they have an action-history row.
export async function canAccessPO(poId: string | number, user: User) {
  const result = await db.query(
    `SELECT p.id FROM purchase_orders p
     WHERE p.id = $1 AND (
       p.creator_id = $2 OR
       ($3 = TRUE AND (p.status = 'SUBMITTED' OR EXISTS (
         SELECT 1 FROM po_actions a WHERE a.po_id = p.id AND a.actor_id = $2
       )))
     )`, [poId, user.id, user.is_approver]
  );
  return (result.rowCount ?? 0) > 0;
}
