
"use client";

import { useEffect, useState } from "react";

type User = {
  id: number;
  username: string;
  is_creator: boolean;
  is_approver: boolean;
};

type Item = {
  sku: string;
  description: string;
  qty: string;
  unit_price: string;
};

type PO = {
  id: number;
  po_number: string;
  po_date: string;
  vendor_name: string;
  total_paise: number;
  status: string;
  pdf_path: string | null;
  reject_reason: string | null;
  creator_name?: string;
};

const emptyItem: Item = {
  sku: "",
  description: "",
  qty: "1",
  unit_price: "",
};

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [username, setUsername] = useState("creator1");
  const [password, setPassword] = useState("Creator@123");
  const [pos, setPos] = useState<PO[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  const [poNumber, setPoNumber] = useState("");
  const [poDate, setPoDate] = useState("");
  const [vendor, setVendor] = useState("");
  const [items, setItems] = useState<Item[]>([{ ...emptyItem }]);
  const [editingId, setEditingId] = useState<number | null>(null);

  async function loadPOs() {
    const response = await fetch("/api/pos");
    if (!response.ok) return;
    const data = await response.json();
    setPos(data.pos || []);
  }

  async function checkSession() {
    const response = await fetch("/api/auth/me");
    if (response.ok) {
      const data = await response.json();
      setUser(data.user || data);
      await loadPOs();
    }
  }

  useEffect(() => {
  const today = new Date();
  const localDate = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0"),
  ].join("-");

  setPoDate(localDate);
  checkSession();
}, []);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setMessage("");
    setLoading(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.error || "Login failed");

      setUser(data.user || data);
      setMessage("Logged in successfully");
      await loadPOs();
    } catch (error: any) {
      setMessage(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setPos([]);
    setSelected(null);
    setMessage("Logged out");
  }

  function resetForm() {
    setPoNumber("");
    setPoDate(new Date().toISOString().slice(0, 10));
    setVendor("");
    setItems([{ ...emptyItem }]);
    setEditingId(null);
  }

  function updateItem(index: number, key: keyof Item, value: string) {
    setItems((old) =>
      old.map((item, i) => i === index ? { ...item, [key]: value } : item)
    );
  }

  const totalPaise = items.reduce((sum, item) => {
    const qty = Number(item.qty);
    const price = Number(item.unit_price);
    if (!Number.isFinite(qty) || !Number.isFinite(price)) return sum;
    return sum + Math.round(qty * price * 100);
  }, 0);

  async function savePO(e: React.FormEvent) {
    e.preventDefault();
    setMessage("");

    const body = {
      po_number: poNumber,
      po_date: poDate,
      vendor_name: vendor,
      total_paise: totalPaise,
      items: items.map((item) => ({
        sku: item.sku,
        description: item.description,
        qty: Number(item.qty),
        unit_price_paise: Math.round(Number(item.unit_price) * 100),
      })),
    };

    try {
      const response = await fetch(
        editingId ? `/api/pos/${editingId}` : "/api/pos",
        {
          method: editingId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );

      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to save PO");

      setMessage(editingId ? "PO updated" : "PO created");
      resetForm();
      await loadPOs();
      if (editingId) await openPO(editingId);
    } catch (error: any) {
      setMessage(error.message);
    }
  }

  async function openPO(id: number) {
    const response = await fetch(`/api/pos/${id}`);
    const data = await response.json();

    if (!response.ok) {
      setMessage(data.error || "Unable to open PO");
      return;
    }

    setSelected(data);
  }

  function editPO() {
    if (!selected) return;

    const po = selected.po;

    setPoNumber(po.po_number);
    setPoDate(String(po.po_date).slice(0, 10));
    setVendor(po.vendor_name);
    setItems(
      selected.items.map((item: any) => ({
        sku: item.sku || "",
        description: item.description,
        qty: String(item.qty),
        unit_price: (Number(item.unit_price_paise) / 100).toFixed(2),
      }))
    );

    setEditingId(Number(po.id));
    setMessage("Editing rejected/draft PO");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function uploadPDF(id: number, file: File) {
    const form = new FormData();
    form.append("file", file);

    const response = await fetch(`/api/pos/${id}/pdf`, {
      method: "POST",
      body: form,
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Upload failed");

    setMessage("PDF uploaded successfully");
    await openPO(id);
    await loadPOs();
  }

  async function extractPDF(id: number) {
    const response = await fetch(`/api/pos/${id}/extract`, {
      method: "POST",
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Extraction failed");

    if (!data.readable) {
      setMessage(data.message);
      return;
    }

    setMessage(
      "Text extracted. Suggested PO number: " +
      (data.suggestions.po_number || "Not detected") +
      ". Check the extraction preview below."
    );

    setSelected((old: any) => ({ ...old, extraction: data }));
  }

  async function submitPO(id: number) {
    const response = await fetch(`/api/pos/${id}/submit`, {
      method: "POST",
    });

    const data = await response.json();
    if (!response.ok) {
      setMessage(data.error || "Submission failed");
      return;
    }

    setMessage("PO submitted for approval");
    await loadPOs();
    await openPO(id);
  }

  async function decide(id: number, decision: "APPROVE" | "REJECT") {
    const reason =
      decision === "REJECT"
        ? window.prompt("Enter the rejection reason:") || ""
        : "";

    if (decision === "REJECT" && !reason.trim()) {
      setMessage("A rejection reason is required");
      return;
    }

    const response = await fetch(`/api/pos/${id}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, reason }),
    });

    const data = await response.json();
    if (!response.ok) {
      setMessage(data.error || "Decision failed");
      return;
    }

    setMessage(`PO ${data.status.toLowerCase()}`);
    await loadPOs();
    await openPO(id);
  }

  async function openPDF(id: number) {
    const response = await fetch(`/api/pos/${id}/pdf`);
    const data = await response.json();

    if (!response.ok) {
      setMessage(data.error || "Unable to open PDF");
      return;
    }

    window.open(data.url, "_blank", "noopener,noreferrer");
  }

  if (!user) {
    return (
      <main style={styles.page}>
        <section style={styles.login}>
          <h1>PEP Brands</h1>
          <h2>Purchase Order Approval</h2>
          <p>Sign in to manage purchase orders.</p>

          <form onSubmit={login}>
            <label>Username</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} required />

            <label>Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />

            <button disabled={loading}>
              {loading ? "Signing in..." : "Login"}
            </button>
          </form>

          <p>{message}</p>
          <small>Demo users: creator1, creator2, approver1, lead1</small>
        </section>
      </main>
    );
  }

  return (
    <main style={styles.page}>
      <header style={styles.header}>
        <div>
          <h1>PEP Brands</h1>
          <p>Purchase Order Approval Tool</p>
        </div>
        <div>
          <strong>{user.username}</strong>
          <p>
            {user.is_creator ? "Creator " : ""}
            {user.is_approver ? "Approver" : ""}
          </p>
          <button onClick={logout}>Logout</button>
        </div>
      </header>

      {message && <p style={styles.message}>{message}</p>}

      {user.is_creator && (
        <section style={styles.card}>
          <h2>{editingId ? "Edit Purchase Order" : "Create Purchase Order"}</h2>

          <form onSubmit={savePO}>
            <div style={styles.grid}>
              <label>
                PO Number
                <input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} required />
              </label>

              <label>
                PO Date
                <input type="date" value={poDate} onChange={(e) => setPoDate(e.target.value)} required />
              </label>

              <label>
                Vendor Name
                <input value={vendor} onChange={(e) => setVendor(e.target.value)} required />
              </label>
            </div>

            <h3>Line items</h3>

            {items.map((item, index) => (
              <div key={index} style={styles.item}>
                <input
                  placeholder="SKU"
                  value={item.sku}
                  onChange={(e) => updateItem(index, "sku", e.target.value)}
                />
                <input
                  placeholder="Description"
                  value={item.description}
                  onChange={(e) => updateItem(index, "description", e.target.value)}
                  required
                />
                <input
                  type="number"
                  min="0.001"
                  step="0.001"
                  placeholder="Quantity"
                  value={item.qty}
                  onChange={(e) => updateItem(index, "qty", e.target.value)}
                  required
                />
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  placeholder="Unit price (₹)"
                  value={item.unit_price}
                  onChange={(e) => updateItem(index, "unit_price", e.target.value)}
                  required
                />
                <button
                  type="button"
                  onClick={() => setItems((old) => old.filter((_, i) => i !== index))}
                  disabled={items.length === 1}
                >
                  Remove
                </button>
              </div>
            ))}

            <button
              type="button"
              onClick={() => setItems((old) => [...old, { ...emptyItem }])}
            >
              + Add line item
            </button>

            <h3>Total: ₹{(totalPaise / 100).toFixed(2)}</h3>

            <button type="submit">
              {editingId ? "Save changes" : "Create draft PO"}
            </button>

            {editingId && (
              <button type="button" onClick={resetForm}>Cancel edit</button>
            )}
          </form>
        </section>
      )}

      <section style={styles.card}>
        <h2>Purchase Orders</h2>

        <button onClick={loadPOs}>Refresh</button>

        {pos.length === 0 && <p>No purchase orders yet.</p>}

        {pos.map((po) => (
          <div key={po.id} style={styles.poRow}>
            <div>
              <strong>{po.po_number}</strong>
              <p>{po.vendor_name} · ₹{(Number(po.total_paise) / 100).toFixed(2)}</p>
              <small>{po.status} · {po.creator_name || "Your PO"}</small>
            </div>
            <button onClick={() => openPO(po.id)}>Open</button>
          </div>
        ))}
      </section>

      {selected && (
        <section style={styles.card}>
          <h2>PO Details: {selected.po.po_number}</h2>

          <p><strong>Vendor:</strong> {selected.po.vendor_name}</p>
          <p><strong>Date:</strong> {String(selected.po.po_date).slice(0, 10)}</p>
          <p><strong>Status:</strong> {selected.po.status}</p>
          <p><strong>Total:</strong> ₹{(Number(selected.po.total_paise) / 100).toFixed(2)}</p>

          {selected.po.reject_reason && (
            <p><strong>Rejection reason:</strong> {selected.po.reject_reason}</p>
          )}

          <h3>Line items</h3>
          {selected.items.map((item: any) => (
            <p key={item.id}>
              {item.description} — Qty {item.qty} — ₹
              {(Number(item.unit_price_paise) / 100).toFixed(2)} each
            </p>
          ))}

          <p>
            <button onClick={() => openPDF(Number(selected.po.id))}>
              Open PDF
            </button>
          </p>

          {user.is_creator &&
            Number(selected.po.creator_id) === user.id &&
            ["DRAFT", "REJECTED"].includes(selected.po.status) && (
              <>
                <label>
                  Upload PO PDF (max 5 MB)
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={async (e) => {
                      const file = e.currentTarget.files?.[0];
                      if (!file) return;
                      try {
                        await uploadPDF(Number(selected.po.id), file);
                      } catch (error: any) {
                        setMessage(error.message);
                      }
                      e.currentTarget.value = "";
                    }}
                  />
                </label>

                {selected.po.pdf_path && (
                  <>
                    <button onClick={() => extractPDF(Number(selected.po.id))}>
                      Extract PDF text
                    </button>
                    <button onClick={() => submitPO(Number(selected.po.id))}>
                      {selected.po.status === "REJECTED" ? "Resubmit PO" : "Submit for approval"}
                    </button>
                  </>
                )}

                <button onClick={editPO}>Edit PO</button>
              </>
            )}

          {selected.extraction && (
            <div>
              <h3>PDF extraction preview</h3>
              <p>{selected.extraction.message}</p>
              <pre style={styles.preview}>
                {selected.extraction.text_preview}
              </pre>
            </div>
          )}

          {user.is_approver &&
            Number(selected.po.creator_id) !== user.id &&
            selected.po.status === "SUBMITTED" && (
              <div>
                <button onClick={() => decide(Number(selected.po.id), "APPROVE")}>
                  Approve
                </button>
                <button onClick={() => decide(Number(selected.po.id), "REJECT")}>
                  Reject
                </button>
              </div>
            )}

          <h3>Action history</h3>
          {selected.actions.map((action: any) => (
            <p key={action.id}>
              {action.action} by {action.actor_name} — {action.remark || ""}
            </p>
          ))}

          <button onClick={() => setSelected(null)}>Close details</button>
        </section>
      )}
    </main>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: {
    maxWidth: 1100,
    margin: "0 auto",
    padding: 24,
    fontFamily: "Arial, sans-serif",
    color: "#182230",
  },
  login: {
    maxWidth: 420,
    margin: "80px auto",
    padding: 28,
    border: "1px solid #ddd",
    borderRadius: 12,
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottom: "1px solid #ddd",
    paddingBottom: 16,
    marginBottom: 20,
  },
  card: {
    border: "1px solid #ddd",
    borderRadius: 12,
    padding: 20,
    marginBottom: 20,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
    gap: 12,
  },
  item: {
    display: "grid",
    gridTemplateColumns: "1fr 2fr 1fr 1fr auto",
    gap: 8,
    marginBottom: 10,
  },
  poRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottom: "1px solid #eee",
    padding: "12px 0",
  },
  message: {
    background: "#f0f4f8",
    padding: 12,
    borderRadius: 8,
  },
  preview: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: 300,
    overflow: "auto",
    background: "#f4f4f4",
    padding: 12,
  },
};
