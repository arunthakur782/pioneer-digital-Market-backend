const express = require("express");
const cors = require("cors");
const axios = require("axios");
const crypto = require("crypto");
require("dotenv").config();

const app = express();
app.use(cors());
app.use(express.json());

const PI_API_KEY = process.env.PI_API_KEY || "";
const ADMIN_PIN = process.env.ADMIN_PIN || "change-this-strong-pin";
const SESSION_SECRET = process.env.SESSION_SECRET || "pdm-secret-key-change-in-render";
const PORT = process.env.PORT || 3000;

let db = null;
try {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const admin = require("firebase-admin");
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    db = admin.firestore();
    console.log("Firebase Admin Firestore connected.");
  }
} catch (err) {
  console.warn("Firebase Admin not initialized:", err.message);
}

function signAdminToken() {
  const payload = Buffer.from(
    JSON.stringify({ role: "admin", exp: Date.now() + 12 * 60 * 60 * 1000 })
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

function isValidAdminRequest(req) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token || !token.includes(".")) return false;

  const [payload, sig] = token.split(".");
  const expectedSig = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(payload)
    .digest("base64url");
  if (sig !== expectedSig) return false;

  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    return data.role === "admin" && data.exp >= Date.now();
  } catch {
    return false;
  }
}

function verifyAdminToken(req, res, next) {
  if (!isValidAdminRequest(req)) {
    return res.status(401).json({ error: "Unauthorized or expired token" });
  }
  next();
}

app.get("/", (req, res) => {
  res.json({ status: "ok", service: "pioneer-digital-market-backend" });
});

app.post("/api/admin/login", (req, res) => {
  const { pin } = req.body || {};
  if (!pin || String(pin) !== String(ADMIN_PIN)) {
    return res.status(401).json({ success: false, error: "Invalid PIN" });
  }
  const token = signAdminToken();
  res.json({ success: true, token });
});

app.delete("/api/admin/items/:id", verifyAdminToken, async (req, res) => {
  if (!db) {
    return res.status(500).json({ error: "Database not configured" });
  }

  try {
    const itemId = req.params.id;
    await db.collection("items").doc(itemId).delete();
    await db.collection("itemSecrets").doc(itemId).delete();
    res.json({ success: true, deletedId: itemId });
  } catch (err) {
    console.error("Delete item error:", err.message);
    res.status(500).json({ error: "Failed to delete product" });
  }
});

app.post("/api/payments/approve", async (req, res) => {
  const { paymentId } = req.body || {};
  if (!paymentId) return res.status(400).json({ error: "Missing paymentId" });

  try {
    const response = await axios.post(
      `https://api.minepi.com/v2/payments/${paymentId}/approve`,
      {},
      { headers: { Authorization: `Key ${PI_API_KEY}` } }
    );
    res.json({ success: true, data: response.data });
  } catch (err) {
    console.error("Approve error:", err.response?.data || err.message);
    res.status(500).json({ error: "Payment approval failed" });
  }
});

app.post("/api/payments/complete", async (req, res) => {
  const {
    paymentId,
    txid,
    itemId,
    title,
    seller,
    buyer,
    amount,
    commissionPct,
    coupon
  } = req.body || {};
  if (!paymentId || !txid) {
    return res.status(400).json({ error: "Missing paymentId or txid" });
  }

  try {
    const response = await axios.post(
      `https://api.minepi.com/v2/payments/${paymentId}/complete`,
      { txid },
      { headers: { Authorization: `Key ${PI_API_KEY}` } }
    );

    let fileUrl = "";
    if (db && itemId) {
      const pct = Number(commissionPct) || 15;
      const amt = Number(amount) || 0;
      const comm = (amt * pct) / 100;
      const net = amt - comm;

      await db
        .collection("orders")
        .doc(paymentId)
        .set(
          {
            itemId,
            title: title || "",
            seller: seller || "",
            buyer: buyer || "",
            amount: amt,
            commission: comm,
            netAmount: net,
            coupon: coupon || "",
            txid,
            paymentId,
            createdAt: Date.now()
          },
          { merge: true }
        );

      const secretSnap = await db.collection("itemSecrets").doc(itemId).get();
      if (secretSnap.exists) {
        fileUrl = secretSnap.data().fileUrl || "";
      }
    }

    res.json({ success: true, data: response.data, fileUrl });
  } catch (err) {
    console.error("Complete error:", err.response?.data || err.message);
    res.status(500).json({ error: "Payment completion failed" });
  }
});

app.post("/api/items/:id/download", async (req, res) => {
  const itemId = req.params.id;
  const { username } = req.body || {};
  if (!db) return res.status(404).json({ error: "Database not configured" });

  try {
    const itemSnap = await db.collection("items").doc(itemId).get();
    if (!itemSnap.exists) {
      return res.status(404).json({ error: "Product not found" });
    }

    const item = itemSnap.data();
    const isFree = Boolean(
      item.isFree || Number(item.price) === 0 || item.cat === "Free"
    );
    const isVerifiedAdmin = isValidAdminRequest(req);

    if (!isFree && !isVerifiedAdmin) {
      if (!username) {
        return res.status(403).json({ error: "Purchase required" });
      }
      const orderSnap = await db
        .collection("orders")
        .where("itemId", "==", itemId)
        .where("buyer", "==", username)
        .limit(1)
        .get();
      if (orderSnap.empty) {
        return res.status(403).json({ error: "Purchase required" });
      }
    }

    const secretSnap = await db.collection("itemSecrets").doc(itemId).get();
    if (!secretSnap.exists) {
      return res.status(404).json({ error: "Download link not found" });
    }

    res.json({ success: true, fileUrl: secretSnap.data().fileUrl || "" });
  } catch (err) {
    console.error("Download fetch error:", err.message);
    res.status(500).json({ error: "Failed to fetch download URL" });
  }
});

app.listen(PORT, () => {
  console.log(`Pioneer Digital Market backend running on port ${PORT}`);
});
