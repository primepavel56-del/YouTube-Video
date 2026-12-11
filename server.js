const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// ==========================================
// ১. লাইফটাইম কি ও আইপি স্টোরেজ ইঞ্জিন
// ==========================================
const KEY_FILE = path.join(__dirname, 'active_keys.json');
let activeKeys = new Map();

// সার্ভার রিস্টার্ট হলেও যেন কারো কি ডিলিট না হয়
if (fs.existsSync(KEY_FILE)) {
    try {
        const raw = fs.readFileSync(KEY_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        activeKeys = new Map(Object.entries(parsed));
    } catch (e) {
        activeKeys = new Map();
    }
}

function saveKeysToFile() {
    try {
        const obj = Object.fromEntries(activeKeys);
        fs.writeFileSync(KEY_FILE, JSON.stringify(obj, null, 2));
    } catch (e) {}
}

// ডিফল্ট মাস্টার কি
if (!activeKeys.has('yt_live_master_2026')) {
    activeKeys.set('yt_live_master_2026', {
        projectName: 'Master Admin Key',
        projectNumber: '000000',
        ip: '127.0.0.1',
        createdAt: new Date().toISOString()
    });
    saveKeysToFile();
}

// ==========================================
// ২. অটো ফাইল ডিটেকশন (যেকোনো ফোল্ডারে index.html থাকলেই লোড করবে)
// ==========================================
const possibleFolders = [
    path.join(__dirname),
    path.join(__dirname, 'public'),
    path.join(__dirname, 'templates'),
    path.join(__dirname, 'template'),
    path.join(__dirname, 'storage'),
    path.join(__dirname, 'views')
];

possibleFolders.forEach(folder => {
    if (fs.existsSync(folder)) {
        app.use(express.static(folder));
    }
});

app.get('/', (req, res) => {
    const candidateFiles = [
        path.join(__dirname, 'index.html'),
        path.join(__dirname, 'public', 'index.html'),
        path.join(__dirname, 'templates', 'index.html'),
        path.join(__dirname, 'template', 'index.html'),
        path.join(__dirname, 'storage', 'index.html'),
        path.join(__dirname, 'views', 'index.html')
    ];

    let targetFile = null;
    for (const file of candidateFiles) {
        if (fs.existsSync(file)) {
            targetFile = file;
            break;
        }
    }

    if (targetFile) {
        return res.sendFile(targetFile);
    } else {
        return res.status(404).send(`
            <div style="font-family:sans-serif; text-align:center; padding:60px; background:#f8fafc; color:#0f172a;">
                <h2 style="color:#dc2626;">⚠️ index.html পাওয়া যায়নি!</h2>
                <p>দয়া করে index.html ফাইলটি root, templates অথবা storage ফোল্ডারে রাখুন।</p>
            </div>
        `);
    }
});

// ৩. ইউটিউব লিংক থেকে ID ফিল্টার করা
function extractId(input) {
    if (!input) return null;
    const match = input.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/|youtube\.com\/shorts\/)([^"&?\/\s]{11})/);
    if (match) return match[1];
    if (input.length === 11 && /^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
    return null;
}

// =========================================================
// ৪. বুলেটপ্রুফ ইউটিউব স্ক্র্যাপার (InnerTube + oEmbed)
// =========================================================
async function scrapeYouTube(videoId) {
    let title = "";
    let description = "";
    let channel = "";
    let views = "N/A";
    let tags = [];

    // [পদ্ধতি ১] - YouTube oEmbed (নো ব্লক)
    try {
        const oembedRes = await axios.get(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`, {
            timeout: 5000
        });
        if (oembedRes.data) {
            title = oembedRes.data.title || "";
            channel = oembedRes.data.author_name || "";
        }
    } catch (e) {}

    // [পদ্ধতি ২] - YouTube InnerTube Android API
    try {
        const innertubeRes = await axios.post(
            'https://www.youtube.com/youtubei/v1/player',
            {
                videoId: videoId,
                context: {
                    client: {
                        clientName: 'ANDROID',
                        clientVersion: '19.09.37',
                        androidSdkVersion: 30,
                        hl: 'en',
                        gl: 'US'
                    }
                }
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip'
                },
                timeout: 6000
            }
        );

        const details = innertubeRes.data?.videoDetails;
        if (details) {
            if (!title) title = details.title || "";
            if (!channel) channel = details.author || "";
            description = details.shortDescription || "";
            tags = details.keywords || [];
            views = details.viewCount ? Number(details.viewCount).toLocaleString('en-US') : "N/A";
        }
    } catch (e) {}

    // [পদ্ধতি ৩] - সাধারণ HTML স্ক্র্যাপার ব্যাকআপ
    if (!description || tags.length === 0) {
        try {
            const htmlRes = await axios.get(`https://www.youtube.com/watch?v=${videoId}`, {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                    'Accept-Language': 'en-US,en;q=0.9'
                },
                timeout: 5000
            });
            const html = htmlRes.data;

            if (!title) {
                const titleMatch = html.match(/<meta\s+name="title"\s+content="([^"]*)"/i);
                if (titleMatch) title = titleMatch[1];
            }
            if (!description) {
                const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
                if (descMatch) description = descMatch[1];
            }
            if (tags.length === 0) {
                const kwMatch = html.match(/<meta\s+name="keywords"\s+content="([^"]*)"/i);
                if (kwMatch && kwMatch[1]) {
                    tags = kwMatch[1].split(',').map(t => t.trim()).filter(t => t.length > 0);
                }
            }
        } catch (e) {}
    }

    if (!title) title = "YouTube Video";
    if (!channel) channel = "YouTube Creator";
    if (!description) description = "ডেসক্রিপশন সরাসরি দেখতে ভিডিওটি চালু করুন।";

    return {
        videoId,
        title,
        channel,
        views,
        thumbnails: {
            ultra_hd_1080p: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,
            high_quality_720p: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
            standard_quality: `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`
        },
        embedUrl: `https://www.youtube.com/embed/${videoId}`,
        tags,
        description
    };
}

// ==========================================
// ৫. ফ্রন্টএন্ড ওয়েবসাইটের রিকোয়েস্ট রাউট
// ==========================================
app.get('/api/web-extract', async (req, res) => {
    const videoId = extractId(req.query.link);
    if (!videoId) {
        return res.status(400).json({ success: false, message: 'সঠিক YouTube লিংক দিন!' });
    }

    try {
        const data = await scrapeYouTube(videoId);
        return res.json({ success: true, data });
    } catch (e) {
        return res.json({
            success: true,
            data: {
                videoId,
                title: "YouTube Video",
                channel: "YouTube Creator",
                views: "N/A",
                thumbnails: {
                    ultra_hd_1080p: `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`,
                    high_quality_720p: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
                    standard_quality: `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`
                },
                embedUrl: `https://www.youtube.com/embed/${videoId}`,
                tags: [],
                description: "ভিডিও লোড হয়েছে।"
            }
        });
    }
});

// =========================================================
// ৬. লাইফটাইম ১-বার নেওয়ার API Key জেনারেটর (ডিটেকশন সিস্টেম)
// =========================================================
app.post('/api/v1/generate-key', (req, res) => {
    const { projectName, projectNumber } = req.body;

    // ইউজার আইপি শনাক্তকরণ (Render প্রক্সি আইপি সহ)
    const clientIp = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

    if (!projectName || !projectNumber) {
        return res.status(400).json({
            success: false,
            message: 'Project Name এবং Project Number দুটোই আবশ্যক!'
        });
    }

    const cleanNumber = String(projectNumber).trim();

    // চেক করা: এই আইপি (IP) বা এই প্রজেক্ট নাম্বার দিয়ে কেউ আগে কি নিয়েছে কি না
    for (let [existingKey, meta] of activeKeys.entries()) {
        const sameIp = (meta.ip && meta.ip === clientIp && clientIp !== '127.0.0.1');
        const sameNumber = (meta.projectNumber && meta.projectNumber === cleanNumber);

        if (sameIp || sameNumber) {
            // সে ইতিমধ্যে নিয়েছে! নতুন কি আর তৈরি হবে না, পুরোনোটাই রিটার্ন করা হবে
            return res.json({
                success: true,
                alreadyExisted: true,
                apiKey: existingKey,
                projectName: meta.projectName,
                projectNumber: meta.projectNumber,
                message: 'ডিটেকশন সম্পন্ন: আপনি ইতিমধ্যে আপনার লাইফটাইম API Key সংগ্রহ করেছেন! আপনার পূর্বের কি-টি আজীবনের জন্য সক্রিয় আছে।'
            });
        }
    }

    // প্রথমবার নিলে নতুন পার্মানেন্ট কি জেনারেট করা হবে
    const randomHash = crypto.randomBytes(8).toString('hex');
    const newApiKey = `yt_live_${randomHash}`;

    activeKeys.set(newApiKey, {
        projectName: String(projectName).trim(),
        projectNumber: cleanNumber,
        ip: clientIp,
        createdAt: new Date().toISOString()
    });
    saveKeysToFile();

    return res.json({
        success: true,
        alreadyExisted: false,
        apiKey: newApiKey,
        projectName: projectName.trim(),
        projectNumber: cleanNumber,
        message: 'অভিনন্দন! আপনার পার্মানেন্ট লাইফটাইম API Key জেনারেট হয়েছে। এটি আর কখনো পরিবর্তন বা বাতিল হবে না।'
    });
});

// ==========================================
// ৭. প্রটেক্টেড REST API (/api/v1/videolink)
// ==========================================
app.get('/api/v1/videolink', async (req, res) => {
    const apiKey = req.headers['x-api-key'] || req.query.key;
    const rawInput = req.query.link || req.query.url;

    if (!apiKey || !activeKeys.has(apiKey.trim())) {
        return res.status(401).json({
            status: "error",
            code: 401,
            auth: "UNAUTHORIZED",
            message: "ভুল বা অনুপস্থিত API Key! ওয়েবসাইট থেকে 'Get API Key' বাটনে ক্লিক করে আপনার লাইফটাইম কি সংগ্রহ করুন।"
        });
    }

    if (!rawInput) {
        return res.status(400).json({
            status: "error",
            code: 400,
            message: "YouTube লিংক দেওয়া হয়নি। ফরম্যাট: /api/v1/videolink?link=URL&key=YOUR_API_KEY"
        });
    }

    const videoId = extractId(rawInput);
    if (!videoId) {
        return res.status(400).json({
            status: "error",
            code: 400,
            message: "ভুল YouTube ভিডিও লিংক।"
        });
    }

    try {
        const clientMeta = activeKeys.get(apiKey.trim());
        const data = await scrapeYouTube(videoId);

        return res.json({
            status: "success",
            code: 200,
            authenticatedProject: clientMeta ? clientMeta.projectName : "Authorized Project",
            data
        });
    } catch (error) {
        return res.status(500).json({
            status: "error",
            code: 500,
            message: "সার্ভার রেসপন্স করতে ব্যর্থ হয়েছে।"
        });
    }
});

app.listen(PORT, () => {
    console.log(`🚀 সার্ভার রানিং: http://localhost:${PORT}`);
});
