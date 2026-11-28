
"use client";

import { useEffect, useMemo, useState } from "react";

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
  line_total: string;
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
  creator_id: number;
  creator_name?: string;
  extraction_method?: string;
};

const blank: Item = {
  sku: "",
  description: "",
  qty: "1",
  unit_price: "",
  line_total: "",
};

// Calculate today's date in the browser's local timezone.
const todayLocal = () => {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
};

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
  }).format(paise / 100);

const displayDate = (date: string) => {
  const d = new Date(`${String(date).slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? date
    : d.toLocaleDateString("en-GB");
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
  const [total, setTotal] = useState("");
  const [items, setItems] = useState<Item[]>([{ ...blank }]);
  const [editingId, setEditingId] = useState<number | null>(null);

  const [extractionMethod, setExtractionMethod] =
    useState<"manual" | "text_layer">("manual");

  const [warnings, setWarnings] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  async function loadPOs() {
    const r = await fetch("/api/pos");
    if (r.ok) setPos((await r.json()).pos || []);
  }

  async function check() {
    const r = await fetch("/api/auth/me");

    if (r.ok) {
      const d = await r.json();
      setUser(d.user);
      await loadPOs();
    }
  }

  // Initialize the date after the component mounts in the browser.
  useEffect(() => {
    check();
    setPoDate(todayLocal());
  }, []);

  const computed = useMemo(
    () =>
      items.reduce(
        (sum, x) =>
          sum +
          Math.round(
            Number(x.qty || 0) * Number(x.unit_price || 0) * 100
          ),
        0
      ),
    [items]
  );

  const selectedHasErrors =
    !!selected &&
    (
      !selected.po.po_number?.trim() ||
      !selected.po.vendor_name?.trim() ||
      !selected.po.pdf_path ||
      !Number.isSafeInteger(Number(selected.po.total_paise)) ||
      Number(selected.po.total_paise) <= 0 ||
      selected.items.some(
        (x: any) =>
          Number(x.qty) <= 0 ||
          !Number.isSafeInteger(Number(x.unit_price_paise)) ||
          Number(x.unit_price_paise) <= 0 ||
          !x.description?.trim() ||
          Math.abs(
            Number(x.line_total_paise) -
            Math.round(Number(x.qty) * Number(x.unit_price_paise))
          ) > 100
      ) ||
      (
        selected.items.length > 0 &&
        Math.abs(
          selected.items.reduce(
            (a: number, x: any) =>
              a + Math.round(Number(x.qty) * Number(x.unit_price_paise)),
            0
          ) - Number(selected.po.total_paise)
        ) > 100
      )
    );

  function reset() {
    setPoNumber("");
    setPoDate(todayLocal());
    setVendor("");
    setTotal("");
    setItems([{ ...blank }]);
    setEditingId(null);
    setExtractionMethod("manual");
    setWarnings([]);
    setFieldErrors({});
  }

  function setItem(i: number, k: keyof Item, v: string) {
    setItems((old) =>
      old.map((x, n) => (n === i ? { ...x, [k]: v } : x))
    );
  }

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    try {
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      const d = await r.json();

      if (!r.ok) throw Error(d.error);

      setUser(d.user);
      await loadPOs();
      setMessage("Signed in");
    } catch (e: any) {
      setMessage(e.message);
    } finally {
      setLoading(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setPos([]);
    setSelected(null);
  }

  async function extract(file: File) {
    const f = new FormData();
    f.append("file", file);

    const r = await fetch("/api/pos/extract-upload", {
      method: "POST",
      body: f,
    });

    const d = await r.json();

    if (!r.ok) throw Error(d.error);

    if (!d.readable) {
      setWarnings([d.message]);
      setExtractionMethod("manual");
      setMessage(d.message);
      return;
    }

    setPoNumber(d.fields.po_number || "");
    setPoDate(d.fields.po_date || todayLocal());
    setVendor(d.fields.vendor_name || "");
    setTotal(String((d.fields.total_paise || 0) / 100));

    setItems(
      (d.items || []).map((x: any) => ({
        sku: x.sku || "",
        description: x.description,
        qty: String(x.qty),
        unit_price: (x.unit_price_paise / 100).toFixed(2),
        line_total: (x.line_total_paise / 100).toFixed(2),
      }))
    );

    if (!d.items?.length) setItems([{ ...blank }]);

    setExtractionMethod("text_layer");
    setWarnings(d.checks?.warnings || []);

    setFieldErrors(
      Object.fromEntries(
        (d.checks?.errors || []).map((x: any) => [x.field, x.message])
      )
    );

    setMessage(
      d.duplicate
        ? "This PO number already exists"
        : "Text extracted. Review and correct every field before saving."
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setMessage("");
    setFieldErrors({});

    const body = {
      po_number: poNumber,
      po_date: poDate,
      vendor_name: vendor,
      total_paise: Math.round(Number(total) * 100),
      extraction_method: extractionMethod,
      items: items
        .filter((x) => x.description.trim())
        .map((x) => ({
          sku: x.sku,
          description: x.description,
          qty: Number(x.qty),
          unit_price_paise: Math.round(Number(x.unit_price) * 100),
          line_total_paise: x.line_total
            ? Math.round(Number(x.line_total) * 100)
            : Math.round(
                Number(x.qty) * Number(x.unit_price) * 100
              ),
        })),
    };

    try {
      const r = await fetch(
        editingId ? `/api/pos/${editingId}` : "/api/pos",
        {
          method: editingId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );

      const d = await r.json();

      if (!r.ok) {
        setFieldErrors(
          Object.fromEntries(
            (d.errors || []).map((x: any) => [x.field, x.message])
          )
        );
        throw Error(d.error || "Unable to save draft");
      }

      const id = editingId || d.po.id;

      if (!editingId) setEditingId(Number(id));

      const fileInput = document.getElementById(
        "pdf-file"
      ) as HTMLInputElement;

      const file = fileInput?.files?.[0];

      if (file) {
        const f = new FormData();
        f.append("file", file);

        const up = await fetch(`/api/pos/${id}/pdf`, {
          method: "POST",
          body: f,
        });

        const ud = await up.json();

        if (!up.ok) throw Error(ud.error);

        fileInput.value = "";
      }

      setMessage("Draft saved");
      reset();
      await loadPOs();
      await openPO(id);
    } catch (e: any) {
      setMessage(e.message);
    }
  }

  async function openPO(id: number) {
    const r = await fetch(`/api/pos/${id}`);
    const d = await r.json();

    if (!r.ok) {
      setMessage(d.error);
      return;
    }

    setSelected(d);
  }

  function edit() {
    const p = selected.po;

    setPoNumber(p.po_number);
    setPoDate(String(p.po_date).slice(0, 10));
    setVendor(p.vendor_name);
    setTotal((Number(p.total_paise) / 100).toFixed(2));
    setExtractionMethod(p.extraction_method || "manual");

    setItems(
      selected.items.map((x: any) => ({
        sku: x.sku || "",
        description: x.description,
        qty: String(x.qty),
        unit_price: (Number(x.unit_price_paise) / 100).toFixed(2),
        line_total: (Number(x.line_total_paise) / 100).toFixed(2),
      }))
    );

    setEditingId(Number(p.id));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function submit(id: number) {
    const r = await fetch(`/api/pos/${id}/submit`, {
      method: "POST",
    });

    const d = await r.json();

    if (!r.ok) {
      setFieldErrors(
        Object.fromEntries(
          (d.errors || []).map((x: any) => [x.field, x.message])
        )
      );
      setMessage(d.error || "Submit failed");
      return;
    }

    setMessage("Submitted for approval");
    await loadPOs();
    await openPO(id);
  }

  async function decide(decision: "APPROVE" | "REJECT") {
    if (!selected) return;

    if (decision === "REJECT") {
      setRejectOpen(true);
      return;
    }

    await sendDecision("APPROVE", "");
  }

  async function sendDecision(
    decision: "APPROVE" | "REJECT",
    reason: string
  ) {
    const id = Number(selected.po.id);

    const r = await fetch(`/api/pos/${id}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, reason }),
    });

    const d = await r.json();

    if (!r.ok) {
      setMessage(d.error);
      return;
    }

    setRejectOpen(false);
    setRejectReason("");
    setMessage(`PO ${d.status.toLowerCase()}`);

    await loadPOs();
    await openPO(id);
  }

  async function openPDF(id: number) {
    const r = await fetch(`/api/pos/${id}/pdf`);
    const d = await r.json();

    if (!r.ok) {
      setMessage(d.error);
      return;
    }

    window.open(d.url, "_blank", "noopener,noreferrer");
  }

  if (!user)
    return (
      <main style={s.page}>
        <section style={s.card}>
          <h1>PEP Brands · PO Approval</h1>

          <form onSubmit={login}>
            <label>
              Username
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>

            <label>
              Password
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>

            <button disabled={loading}>
              {loading ? "Signing in…" : "Login"}
            </button>
          </form>

          <p>{message}</p>
          <small>Demo accounts: creator1, creator2, approver1, lead1</small>
        </section>
      </main>
    );

  return (
    <main style={s.page}>
      <header style={s.header}>
        <div>
          <h1>PEP Brands</h1>
          <p>Purchase Order Approval</p>
        </div>

        <div>
          {user.username} · {user.is_creator ? "Creator" : ""}{" "}
          {user.is_approver ? "Approver" : ""}
          <button onClick={logout}>Logout</button>
        </div>
      </header>

      {message && <p style={s.notice}>{message}</p>}

      {user.is_creator && (
        <section style={s.card}>
          <h2>{editingId ? "Edit PO" : "Create purchase order draft"}</h2>

          <form onSubmit={save}>
            <div style={s.grid}>
              <label>
                PO number
                <input
                  className={fieldErrors.po_number ? "invalid" : ""}
                  value={poNumber}
                  onChange={(e) => setPoNumber(e.target.value)}
                  required
                />
                <small>{fieldErrors.po_number}</small>
              </label>

              <label>
                PO date
                <input
                  className={fieldErrors.po_date ? "invalid" : ""}
                  type="date"
                  value={poDate}
                  onChange={(e) => setPoDate(e.target.value)}
                  required
                />
                <small>{fieldErrors.po_date}</small>
              </label>

              <label>
                Vendor
                <input
                  className={fieldErrors.vendor_name ? "invalid" : ""}
                  value={vendor}
                  onChange={(e) => setVendor(e.target.value)}
                  required
                />
                <small>{fieldErrors.vendor_name}</small>
              </label>

              <label>
                PO total (₹)
                <input
                  className={fieldErrors.total_paise ? "invalid" : ""}
                  value={total}
                  onChange={(e) => setTotal(e.target.value)}
                  required
                />
                <small>{fieldErrors.total_paise}</small>
              </label>
            </div>

            <label>
              Upload PDF (max 5 MB)
              <input
                id="pdf-file"
                type="file"
                accept="application/pdf,.pdf"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    try {
                      await extract(f);
                    } catch (err: any) {
                      setMessage(err.message);
                    }
                  }
                }}
              />
            </label>

            <label>
              Extraction method{" "}
              <span
                style={{
                  display: "inline-block",
                  padding: "3px 9px",
                  borderRadius: 20,
                  background: "#edf2f7",
                }}
              >
                {extractionMethod}
              </span>

              <select
                value={extractionMethod}
                onChange={(e) =>
                  setExtractionMethod(
                    e.target.value as "manual" | "text_layer"
                  )
                }
              >
                <option value="text_layer">
                  Text layer (reviewed extracted data)
                </option>
                <option value="manual">Manual entry</option>
              </select>
            </label>

            {warnings.map((w) => (
              <p key={w} style={s.warning}>
                {w}
              </p>
            ))}

            {items.every((x) => !x.description.trim()) && (
              <p style={s.warning}>Line items not checked</p>
            )}

            <h3>Line items</h3>

            {items.map((x, i) => (
              <div style={s.item} key={i}>
                <input
                  placeholder="SKU"
                  value={x.sku}
                  onChange={(e) => setItem(i, "sku", e.target.value)}
                />

                <input
                  placeholder="Description"
                  value={x.description}
                  onChange={(e) =>
                    setItem(i, "description", e.target.value)
                  }
                />

                <input
                  className={
                    fieldErrors[`items.${i}.qty`] ? "invalid" : ""
                  }
                  placeholder="Qty"
                  type="number"
                  step="0.001"
                  value={x.qty}
                  onChange={(e) => setItem(i, "qty", e.target.value)}
                />

                <input
                  className={
                    fieldErrors[`items.${i}.unit_price_paise`]
                      ? "invalid"
                      : ""
                  }
                  placeholder="Unit price ₹"
                  value={x.unit_price}
                  onChange={(e) =>
                    setItem(i, "unit_price", e.target.value)
                  }
                />

                <input
                  className={
                    fieldErrors[`items.${i}.line_total_paise`]
                      ? "invalid"
                      : ""
                  }
                  placeholder="Line total ₹"
                  value={
                    x.line_total ||
                    (Number(x.qty) * Number(x.unit_price)).toFixed(2)
                  }
                  onChange={(e) =>
                    setItem(i, "line_total", e.target.value)
                  }
                />

                <button
                  type="button"
                  onClick={() =>
                    setItems((old) => old.filter((_, n) => n !== i))
                  }
                >
                  Remove
                </button>

                {[
                  "qty",
                  "unit_price_paise",
                  "line_total_paise",
                  "description",
                ].map(
                  (k) =>
                    fieldErrors[`items.${i}.${k}`] && (
                      <small key={k} style={s.error}>
                        {fieldErrors[`items.${i}.${k}`]}
                      </small>
                    )
                )}
              </div>
            ))}

            <button
              type="button"
              onClick={() =>
                setItems((old) => [...old, { ...blank }])
              }
            >
              Add line
            </button>

            <p>
              Calculated lines total: <b>{money(computed)}</b>
            </p>

            <button type="submit">
              {editingId ? "Save changes" : "Save draft"}
            </button>

            {editingId && (
              <button type="button" onClick={reset}>
                Cancel
              </button>
            )}
          </form>
        </section>
      )}

      <section style={s.card}>
        <h2>
          {user.is_approver
            ? "Approver queue / accessible POs"
            : "Your purchase orders"}
        </h2>

        <button onClick={loadPOs}>Refresh</button>

        {pos.map((p) => (
          <div style={s.row} key={p.id}>
            <div>
              <b>{p.po_number}</b>
              <p>
                {p.vendor_name} · {money(Number(p.total_paise))}
              </p>
              <small>
                {p.status} · {p.creator_name} · {displayDate(p.po_date)}
              </small>
            </div>

            <button onClick={() => openPO(p.id)}>Open</button>
          </div>
        ))}
      </section>

      {selected && (
        <section style={s.card}>
          <h2>{selected.po.po_number}</h2>

          <p>
            {selected.po.vendor_name} ·{" "}
            {displayDate(selected.po.po_date)} · {selected.po.status}
          </p>

          <p>
            Total: {money(Number(selected.po.total_paise))} · Extraction:{" "}
            {selected.po.extraction_method || "manual"}
          </p>

          {selected.po.reject_reason && (
            <p style={s.warning}>
              Rejected: {selected.po.reject_reason}
            </p>
          )}

          {selected.items.length === 0 && (
            <p style={s.warning}>Line items not checked</p>
          )}

          <table style={s.table}>
            <thead>
              <tr>
                <th>SKU</th>
                <th>Description</th>
                <th>Qty</th>
                <th>Unit price</th>
                <th>Line total</th>
              </tr>
            </thead>

            <tbody>
              {selected.items.map((it: any) => (
                <tr key={it.id}>
                  <td>{it.sku}</td>
                  <td>{it.description}</td>
                  <td>{it.qty}</td>
                  <td>{money(Number(it.unit_price_paise))}</td>
                  <td>{money(Number(it.line_total_paise))}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {selected.po.pdf_path && (
            <button onClick={() => openPDF(Number(selected.po.id))}>
              Open PDF
            </button>
          )}

          {user.is_creator &&
            Number(selected.po.creator_id) === user.id &&
            ["DRAFT", "REJECTED"].includes(selected.po.status) && (
              <>
                <button onClick={edit}>Edit</button>

                <button
                  disabled={
                    selectedHasErrors ||
                    Object.keys(fieldErrors).length > 0
                  }
                  onClick={() => submit(Number(selected.po.id))}
                >
                  {selected.po.status === "REJECTED"
                    ? "Resubmit"
                    : "Submit for approval"}
                </button>
              </>
            )}

          {user.is_approver &&
            Number(selected.po.creator_id) !== user.id &&
            selected.po.status === "SUBMITTED" && (
              <>
                <button onClick={() => decide("APPROVE")}>
                  Approve
                </button>

                <button onClick={() => decide("REJECT")}>
                  Reject
                </button>
              </>
            )}

          <h3>Action history</h3>

          {selected.actions.map((a: any) => (
            <p key={a.id}>
              {a.action} · {a.actor_name} ·{" "}
              {new Date(a.created_at).toLocaleString("en-IN")} · {a.remark}
            </p>
          ))}

          <button onClick={() => setSelected(null)}>Close</button>
        </section>
      )}

      {rejectOpen && (
        <div style={s.modal}>
          <div style={s.modalBody}>
            <h2>Reject purchase order</h2>

            <label>
              Reason
              <textarea
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                rows={4}
              />
            </label>

            <button
              onClick={() => sendDecision("REJECT", rejectReason)}
              disabled={!rejectReason.trim()}
            >
              Confirm rejection
            </button>

            <button onClick={() => setRejectOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </main>
  );
}

const s: Record<string, React.CSSProperties> = {
  page: {
    maxWidth: 1100,
    margin: "auto",
    padding: 24,
    fontFamily: "Arial,sans-serif",
    color: "#182230",
  },
  card: {
    border: "1px solid #ddd",
    borderRadius: 12,
    padding: 20,
    marginBottom: 20,
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottom: "1px solid #ddd",
    paddingBottom: 16,
    marginBottom: 20,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))",
    gap: 12,
  },
  item: {
    display: "grid",
    gridTemplateColumns: ".8fr 2fr .7fr 1fr 1fr auto",
    gap: 8,
    marginBottom: 10,
  },
  row: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    borderBottom: "1px solid #eee",
    padding: 12,
  },
  notice: {
    background: "#eef3f8",
    padding: 12,
  },
  warning: {
    background: "#fff0f0",
    color: "#9d1717",
    padding: 10,
  },
  error: {
    color: "#b00020",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    margin: "16px 0",
  },
  modal: {
    position: "fixed",
    inset: 0,
    background: "#0008",
    display: "grid",
    placeItems: "center",
    zIndex: 5,
  },
  modalBody: {
    background: "white",
    padding: 24,
    borderRadius: 12,
    width: "min(500px,90vw)",
  },
};
