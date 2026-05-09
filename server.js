require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bodyParser = require('body-parser');
const multer = require('multer');
const nodemailer = require('nodemailer');
const fs = require('fs');
const axios = require('axios');
const Item = require('./models/Item');
const User = require('./models/user');

const app = express();

app.use(express.json());
app.use(cors());
app.use(bodyParser.json());
app.use(express.static('public'));
app.use('/uploads', express.static('uploads'));

// Multer setup (same as before)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname.replace(/\s+/g,'_'))
});
const upload = multer({ storage });

// DB connection
console.log('Mongo URI:', process.env.MONGO_URI);
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('DB connected'))
  .catch(err => console.error('DB connection error:', err));

// Small utility: keyword extraction (same idea as yours)
function extractKeywordsFromText(text) {
  const lowerText = (text || '').toLowerCase();
  let item = '';
  let color = '';
  let locations = [];

  const itemWords = ['wallet', 'bag', 'phone', 'watch', 'keys', 'laptop', 'umbrella', 'id card', 'purse', 'book', 'bottle'];
  for (const word of itemWords) { if (!item && lowerText.includes(word)) item = word; }

  const colorWords = ['black', 'white', 'red', 'blue', 'green', 'yellow', 'pink', 'brown', 'grey', 'gray', 'orange', 'purple'];
  for (const word of colorWords) { if (!color && lowerText.includes(word)) color = word; }

  const locationWords = ['majestic', 'railway', 'bus', 'mall', 'college', 'station', 'market', 'temple', 'theatre', 'hospital', 'metro'];
  locations = locationWords.filter(loc => lowerText.includes(loc));

  return { item, color, locations };
}

/**
 * NEW endpoint: /api/audio-to-text
 * Accepts uploaded audio file and returns transcript + extracted keywords + emotion.
 * This isolates transcription from final report saving so frontend can autofill and let user verify.
 */
app.post('/api/audio-to-text', upload.single('audio'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No audio file uploaded' });

    const audioPath = req.file.path;
    console.log('Received audio for transcription:', audioPath);

    // 1) Upload audio to AssemblyAI
    const uploadRes = await axios({
      method: 'post',
      url: 'https://api.assemblyai.com/v2/upload',
      headers: {
        authorization: process.env.ASSEMBLY_API_KEY,
        'transfer-encoding': 'chunked'
      },
      data: fs.createReadStream(audioPath)
    });

    const audioUrl = uploadRes.data.upload_url;
    console.log('AssemblyAI upload URL received');

    // 2) Create transcript with emotion detection and auto punctuation
    const createRes = await axios.post(
      'https://api.assemblyai.com/v2/transcript',
      {
        audio_url: audioUrl,
        // request emotion detection
        emotion_detection: true,
        // optionally enable keywords or auto chapters if needed
        auto_chapters: false,
        punctuate: true
      },
      { headers: { authorization: process.env.ASSEMBLY_API_KEY } }
    );

    const transcriptId = createRes.data.id;
    console.log('Transcript created. id=', transcriptId);

    // 3) Poll for completion (with timeout)
    let attempts = 0;
    const maxAttempts = 60; // 60 * 3s = ~180s (3 minutes). You can adjust.
    let finalRes;
    while (attempts < maxAttempts) {
      attempts++;
      await new Promise(r => setTimeout(r, 3000));
      const check = await axios.get(`https://api.assemblyai.com/v2/transcript/${transcriptId}`, {
        headers: { authorization: process.env.ASSEMBLY_API_KEY }
      });
      if (check.data.status === 'completed') {
        finalRes = check.data;
        break;
      }
      if (check.data.status === 'error') {
        console.error('AssemblyAI transcription error:', check.data.error);
        return res.status(500).json({ error: 'Transcription failed', details: check.data.error });
      }
    }

    if (!finalRes) {
      // timed out
      console.warn('Transcription timed out after polling');
      return res.status(202).json({ processing: true, transcriptId });
    }

    // Extract emotion and keywords
    let emotionResult = 'neutral';
    if (finalRes.emotion_scores && finalRes.emotion_scores.length > 0) {
      emotionResult = finalRes.emotion_scores[0].emotion || 'neutral';
    }

    const { item: extractedItem, color: extractedColor, locations: extractedLocations } = extractKeywordsFromText(finalRes.text || '');

    // Return extracted info
    res.json({
      text: finalRes.text || '',
      item: extractedItem,
      color: extractedColor,
      locations: extractedLocations,
      emotion: emotionResult
    });

  } catch (err) {
    console.error("Error in /api/audio-to-text:");
  if (err.response) {
    console.error("Status:", err.response.status);
    console.error("Headers:", err.response.headers);
    console.error("Data:", err.response.data);
  } else {
    console.error(err.message || err);
  }

  res.status(500).json({
    error: "Audio processing failed",
    details: err.response?.data || err.message
  });

  }
});

/**
 * Updated /api/report
 * This endpoint now expects the final, user-verified data and just saves it + runs matching logic.
 * Important fixes:
 * - Save image path as '/uploads/filename' so frontend can display it directly.
 * - Location matching uses $elemMatch / $in to match arrays reliably.
 */
const cpUpload = upload.fields([{ name: 'image', maxCount: 1 }, { name: 'audio', maxCount: 1 }]);

app.post('/api/report', cpUpload, async (req, res) => {
  try {
    console.log('Report body:', req.body);
    console.log('Files:', req.files);

    const { item, color, location1, location2, location3, email, type } = req.body;
    let locationArr = [location1, location2, location3].filter(Boolean);

    // Use saved filenames -> expose public path when setting image property
    const imagePath = req.files?.image?.[0] ? '/uploads/' + req.files.image[0].filename : '';
    const audioPath = req.files?.audio?.[0] ? '/uploads/' + req.files.audio[0].filename : '';

    // emotion may be provided by frontend (from /api/audio-to-text) or default to neutral
    const emotion = req.body.emotion || 'neutral';

    const itemDoc = new Item({
      item,
      color,
      location: locationArr,
      email,
      type,
      emotion,
      image: imagePath || '',
      audio: audioPath || ''
    });

    const newItem = await itemDoc.save();
    console.log('Item saved:', newItem._id);

    // Matching: ensure matching against array elements properly
    const oppositeType = (type === 'lost') ? 'found' : 'lost';

    // Match if the item strings match (case-insensitive), color matches (if present), and any location element overlaps.
    const query = {
      type: oppositeType,
      email: { $ne: email }
    };

    if (item) {
      // use case-insensitive match for item
      query.item = { $regex: new RegExp(`^${escapeRegExp(item)}$`, 'i') };
    }
    if (color) {
      query.color = { $regex: new RegExp(`^${escapeRegExp(color)}$`, 'i') };
    }
    if (locationArr.length) {
      query.location = { $elemMatch: { $in: locationArr.map(l => new RegExp(escapeRegExp(l), 'i')) } };
    }

    const matches = await Item.find(query);

    if (matches.length > 0) {
      // send emails to both users
      for (const match of matches) {
        const subjectToNewUser = type === 'lost'
          ? 'Good news! Your lost item may have been found'
          : 'Good news! Your found item may match a lost item';

        const messageToNewUser = `Hello,

We found a potential match for your item:
Item: ${match.item}
Color: ${match.color}
Location: ${Array.isArray(match.location) ? match.location.join(', ') : match.location}
Contact the other user at: ${match.email}

Please get in touch to confirm.

Thanks,
Team Item-Vault`;

        try {
          await sendMatchEmail(newItem.email, subjectToNewUser, messageToNewUser);
        } catch (e) {
          console.error('Email to new user failed:', e.message);
        }

        const subjectToMatchUser = oppositeType === 'lost'
          ? 'Potential match for lost item you reported'
          : 'Potential match for found item you reported';

        const messageToMatchUser = `Hello,

Someone reported an item that may match the item you reported:
Item: ${newItem.item}
Color: ${newItem.color}
Location: ${Array.isArray(newItem.location) ? newItem.location.join(', ') : newItem.location}
Contact the other user at: ${newItem.email}

Please get in touch to confirm.

Thanks,
Team Item-Vault`;

        try {
          await sendMatchEmail(match.email, subjectToMatchUser, messageToMatchUser);
        } catch (e) {
          console.error('Email to match user failed:', e.message);
        }
      }

      return res.json({ success: true, match: true });
    }

    return res.json({ success: true, match: false });

  } catch (error) {
    console.error('Error reporting item:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Helper: escape regex special chars
function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Nodemailer transporter
async function sendMatchEmail(to, subject, text) {
  if (!process.env.MAIL_USER || !process.env.MAIL_PASS) {
    console.warn('MAIL_USER or MAIL_PASS not set - skipping email send');
    return;
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.MAIL_USER,
      pass: process.env.MAIL_PASS
    }
  });

  try {
    let info = await transporter.sendMail({
      from: `"Item Vault" <${process.env.MAIL_USER}>`,
      to,
      subject,
      text
    });
    console.log(`Email sent to ${to}: ${info.messageId}`);
  } catch (error) {
    console.error('Error sending email:', error);
    // don't throw - logging enough
  }
}

// Remaining endpoints (user, rewards, leaderboards, confirm-match) - keep your existing routes
// Copy your other routes here (e.g., /api/user, /api/reports, /api/rewards/... etc.)
// For brevity, I've omitted the non-critical ones — keep the code you already had (unchanged).

app.get('/api/reports', async (req, res) => {
  try {
    const items = await Item.find().sort({ date: -1 });
    res.json(items);
  } catch (err) {
    console.error('Failed to fetch reports:', err);
    res.status(500).json({ error: 'Server error while fetching reports' });
  }
});

// Example /api/user route (keep yours unchanged)
app.get('/api/user', async (req, res) => {
  const { email } = req.query;
  try {
    let user = await User.findOne({ email });
    if (!user) {
      user = new User({
        name: 'New User',
        email,
        points: 0,
        badges: [],
        questsCompleted: [],
        redeemedRewards: [],
        thankYouNotes: []
      });
      await user.save();
      console.log('New user created:', email);
    }
    res.json({
      name: user.name, email: user.email, points: user.points,
      badges: user.badges, questsCompleted: user.questsCompleted,
      redeemedRewards: user.redeemedRewards, thankYouNotes: user.thankYouNotes
    });
  } catch (err) {
    console.error('Error fetching user:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// confirm-match route (keep as you already wrote)...
app.post('/api/confirm-match', async (req, res) => {
  const { email } = req.body;
  try {
    const user = await User.findOne({ email });
    if (!user) return res.status(404).send('User not found');
    if (!user.questsCompleted.includes('q3')) {
      user.questsCompleted.push('q3');
      user.points += 75;
      // badge logic
      if (user.points >= 1000 && !user.badges.includes('Trust Champion')) user.badges.push('Trust Champion');
      else if (user.points >= 500 && !user.badges.includes('Gold Guardian')) user.badges.push('Gold Guardian');
      else if (user.points >= 250 && !user.badges.includes('Silver Finder')) user.badges.push('Silver Finder');
      await user.save();
    }
    res.json({ success: true, message: 'Quest q3 completed and points awarded!' });
  } catch (err) {
    console.error('Error in /api/confirm-match:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
