require('dotenv').config();
const crypto = require('crypto');
const express = require("express");
const path = require("path");
const jwt = require("jsonwebtoken");
const fetch = require('node-fetch');
const cookieParser = require('cookie-parser');
const WEBCHAT_SECRET = process.env.WEBCHAT_SECRET;
const DIRECTLINE_ENDPOINT_URI = process.env.DIRECTLINE_ENDPOINT_URI;
const AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET;
const directLineTokenEp = `https://${DIRECTLINE_ENDPOINT_URI || "directline.botframework.com"}/v3/directline/tokens/generate`;

// Initialize the web app instance,
const app = express();
app.use(cookieParser());

let options = {};
// uncomment the line below if you wish to allow only specific domains to embed this page as a frame
//options = {setHeaders: (res, path, stat) => {res.set('Content-Security-Policy', 'frame-ancestors example.com')}};
// Indicate which directory static resources
// (e.g. stylesheets) should be served from.
app.use(express.static(path.join(__dirname, "public"), options));
// begin listening for requests.
const port = process.env.PORT || 8080;
const region = process.env.REGION || "Unknown";

app.listen(port, function() {
    console.log("Express server listening on port " + port);
});

function isUserAuthenticated(){
    // add here the logic to verify the user is authenticated
    return true;
}

const appConfig = {
    isHealthy : false,
    options : {
        method: 'POST',
        headers: {
            'Authorization': 'Bearer ' + WEBCHAT_SECRET
        }
    }
};

function healthResponse(res, statusCode, message) {
    res.status(statusCode).send({
        health: message,
        region: region
    });
}
function healthy(res) {
    healthResponse(res, 200, "Ok");
}

function unhealthy(res) {
    healthResponse(res, 503, "Unhealthy");
}

app.get('/health', async function(req, res){
    if (!appConfig.isHealthy) {
        try {
            const fetchResponse = await fetch(directLineTokenEp, appConfig.options);
            const parsedBody = await fetchResponse.json();
            appConfig.isHealthy = true;
            healthy(res);
        }
        catch (err) {
            unhealthy(res);
        }
    }
    else {
        healthy(res);
    }
});

app.post('/chatBot',  async function(req, res) {
    if (!isUserAuthenticated()) {
        res.status(403).send();
        return;
    }
    try {
        const fetchResponse = await fetch(directLineTokenEp, appConfig.options);
        const parsedBody = await fetchResponse.json();
        var userid = req.query.userId || req.cookies.userid;
        if (!userid) {
            userid = crypto.randomBytes(4).toString('hex');
            res.cookie("userid", userid, { sameSite: "none", secure: true, httpOnly: true, expires: new Date(new Date().setFullYear(new Date().getFullYear() + 1)) });
        }

        var response = {};
        response['userId'] = userid;
        response['userName'] = req.query.userName;
        response['locale'] = req.query.locale;
        response['connectorToken'] = parsedBody.token;

        /*
        //Add any additional attributes
        response['optionalAttributes'] = {age: 33};
        */

        if (req.query.lat && req.query.long)  {
            response['location'] = {lat: req.query.lat, long: req.query.long};
        }
        response['directLineURI'] = DIRECTLINE_ENDPOINT_URI;
        const jwtToken = jwt.sign(response, AUTH_JWT_SECRET);
        res.send(jwtToken);
    }
    catch (err) {
        appConfig.isHealthy = false;
        res.status(err.statusCode).send();
        console.log("failed");
    }
});

// Forwards a finished chat intake and its EOB file to the co-pay intake API.
// Called by the Healthcare agent service bot. Set these App Service settings:
//   FORWARD_SECRET   - shared secret the bot sends in the X-Forward-Key header (required)
//   INTAKE_API_URL   - default https://stratizant.trominosoft.com/api/assistant/intakes
//   INTAKE_API_KEY   - the chat key for the intake API (may be empty for now)
const INTAKE_API_URL = process.env.INTAKE_API_URL || "https://stratizant.trominosoft.com/api/assistant/intakes";
const FILE_HOSTS = (process.env.ATTACHMENT_HOSTS || "botframework.com").split(",").map(h => h.trim()).filter(Boolean);
const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function sameSecret(a, b) {
    const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
    return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

app.post('/api/forward-intake', express.json({ limit: '1mb' }), async function(req, res) {
    const reply = (ok, status, body) => res.status(200).json({ ok: ok, status: status, body: body });
    if (!process.env.FORWARD_SECRET || !sameSecret(req.get('X-Forward-Key'), process.env.FORWARD_SECRET)) {
        res.status(401).json({ error: "unauthorized" });
        return;
    }
    const intake = req.body && req.body.intake;
    const file = req.body && req.body.file;
    if (!intake || typeof intake !== "object") {
        reply(false, 400, { title: "Missing intake." });
        return;
    }
    try {
        const form = new FormData();
        form.append("intake", JSON.stringify(intake));
        if (file && file.contentUrl) {
            const url = new URL(file.contentUrl);
            const hostOk = url.protocol === "https:" && FILE_HOSTS.some(h => url.hostname === h || url.hostname.endsWith("." + h));
            if (!hostOk) {
                reply(false, 400, { title: "File link not allowed.", errors: { file: ["Please upload the file again."] } });
                return;
            }
            const fileRes = await globalThis.fetch(url, { redirect: "error" });
            if (!fileRes.ok) {
                reply(false, 400, { title: "Could not read the uploaded file.", errors: { file: ["Please upload the file again."] } });
                return;
            }
            const bytes = Buffer.from(await fileRes.arrayBuffer());
            if (bytes.length > MAX_FILE_BYTES) {
                reply(false, 400, { title: "File too large.", errors: { file: ["Please upload a file smaller than 10 MB."] } });
                return;
            }
            const type = FILE_TYPES.indexOf(String(file.contentType || "").toLowerCase()) !== -1 ? file.contentType.toLowerCase() : "application/octet-stream";
            const name = String(file.name || "eob").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100);
            form.append("file", new Blob([bytes], { type: type }), name);
        }
        const apiRes = await globalThis.fetch(INTAKE_API_URL, {
            method: "POST",
            headers: { "X-Api-Key": process.env.INTAKE_API_KEY || "" },
            body: form,
            signal: AbortSignal.timeout(30000)
        });
        const text = await apiRes.text();
        let body;
        try { body = JSON.parse(text); } catch (e) { body = { title: text.slice(0, 500) }; }
        reply(apiRes.ok, apiRes.status, body);
    } catch (err) {
        console.error("forward-intake failed:", err && err.message);
        reply(false, 502, { title: "The intake service could not be reached." });
    }
});

// Creates a TrominoCARE call from the TrominoCARE chat intake bot.
// Logs in with the account in the App Service settings, then posts the call.
// App Service settings:
//   FORWARD_SECRET  - shared secret the bot sends in the X-Forward-Key header (required)
//   TCARE_BASE_URL  - default https://trominocaredev.trominosoft.com
//   TCARE_EMAIL     - TrominoCARE login email (required)
//   TCARE_PASSWORD  - TrominoCARE login password (required)
const TCARE_BASE_URL = (process.env.TCARE_BASE_URL || "https://trominocaredev.trominosoft.com").replace(/\/+$/, "");

async function tcareLogin() {
    const loginRes = await globalThis.fetch(TCARE_BASE_URL + "/account/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ email: process.env.TCARE_EMAIL, password: process.env.TCARE_PASSWORD }),
        signal: AbortSignal.timeout(30000)
    });
    let login = {};
    try { login = JSON.parse(await loginRes.text()); } catch (e) { login = {}; }
    const token = login.access_token || login.accessToken || login.token;
    if (!loginRes.ok || !token) {
        console.error("tcare login failed:", loginRes.status);
        return null;
    }
    return token;
}

app.post('/api/tcare-createcall', express.json({ limit: '1mb' }), async function(req, res) {
    const reply = (ok, status, body) => res.status(200).json({ ok: ok, status: status, body: body });
    if (!process.env.FORWARD_SECRET || !sameSecret(req.get('X-Forward-Key'), process.env.FORWARD_SECRET)) {
        res.status(401).json({ error: "unauthorized" });
        return;
    }
    const call = req.body && req.body.call;
    if (!call || typeof call !== "object") {
        reply(false, 400, { title: "Missing call." });
        return;
    }
    if (!process.env.TCARE_EMAIL || !process.env.TCARE_PASSWORD) {
        reply(false, 500, { title: "TrominoCARE login is not set up on the web app." });
        return;
    }
    try {
        const token = await tcareLogin();
        if (!token) {
            reply(false, 401, { title: "TrominoCARE login failed." });
            return;
        }
        const callRes = await globalThis.fetch(TCARE_BASE_URL + "/fieldagent/createcall", {
            method: "POST",
            headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(call),
            signal: AbortSignal.timeout(30000)
        });
        const text = await callRes.text();
        let body;
        try { body = JSON.parse(text); } catch (e) { body = { title: text.slice(0, 1000) }; }
        reply(callRes.ok, callRes.status, body);
    } catch (err) {
        console.error("tcare-createcall failed:", err && err.message);
        reply(false, 502, { title: "TrominoCARE could not be reached." });
    }
});

// Finds TrominoCARE client products that match what the user typed (name, trade name, generic name or NDC).
// Extra App Service setting: TCARE_CLIENT_ID (default 3)
app.post('/api/tcare-products', express.json({ limit: '100kb' }), async function(req, res) {
    const reply = (ok, status, body) => res.status(200).json({ ok: ok, status: status, body: body });
    if (!process.env.FORWARD_SECRET || !sameSecret(req.get('X-Forward-Key'), process.env.FORWARD_SECRET)) {
        res.status(401).json({ error: "unauthorized" });
        return;
    }
    const query = String((req.body && req.body.query) || "").trim().toLowerCase().slice(0, 200);
    if (!process.env.TCARE_EMAIL || !process.env.TCARE_PASSWORD) {
        reply(false, 500, { title: "TrominoCARE login is not set up on the web app." });
        return;
    }
    try {
        const token = await tcareLogin();
        if (!token) {
            reply(false, 401, { title: "TrominoCARE login failed." });
            return;
        }
        const lookRes = await globalThis.fetch(TCARE_BASE_URL + "/call/lookupClientProducts", {
            method: "POST",
            headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ clientId: Number(process.env.TCARE_CLIENT_ID || 3), productName: "", genericName: "", tradeName: "", ndc: "", formulationId: "", strength: "", strengthUnit: "" }),
            signal: AbortSignal.timeout(30000)
        });
        let data = {};
        try { data = JSON.parse(await lookRes.text()); } catch (e) { data = {}; }
        const all = Array.isArray(data.products) ? data.products : [];
        const words = query.replace(/[^a-z0-9-]+/g, " ").split(" ").filter(w => w.length >= 2);
        const qDigits = query.replace(/\D/g, "");
        const hit = p => {
            const names = [p.productName, p.tradeName, p.genericName].map(v => String(v || "").toLowerCase()).filter(Boolean);
            if (names.some(n => query.includes(n) || n.includes(query) || words.includes(n))) { return true; }
            const ndcs = String(p.ndc || "").split(",").map(v => v.replace(/\D/g, "")).filter(Boolean);
            return qDigits.length >= 8 && ndcs.some(n => n === qDigits || n.includes(qDigits));
        };
        const products = (query ? all.filter(hit) : all).slice(0, 8).map(p => ({
            clientProductLicenseId: p.clientProductLicenseId, productName: p.productName, tradeName: p.tradeName, genericName: p.genericName,
            ndc: p.ndc, formulation: p.formulation, strength: p.strength, strengthUnit: p.strengthUnit
        }));
        reply(lookRes.ok, lookRes.status, { products: products, total: all.length });
    } catch (err) {
        console.error("tcare-products failed:", err && err.message);
        reply(false, 502, { title: "TrominoCARE could not be reached." });
    }
});