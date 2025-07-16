
require('dotenv').config();
console.log('MAIL_USER:', process.env.MAIL_USER);
console.log('MAIL_PASS:', process.env.MAIL_PASS ? 'Exists' : 'Missing');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bodyParser = require('body-parser');
const multer = require('multer');
const nodemailer = require('nodemailer');
const Item = require('./models/Item');
const User = require('./models/user'); // Make sure casing matches actual file


const app = express();

// Middleware
app.use(express.json());
app.use(cors());
app.use(bodyParser.json());
app.use(express.static('public'));

app.use('/uploads', express.static('uploads'));



// DB connection
console.log('Mongo URI:', process.env.MONGO_URI);
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('DB connected'))
  .catch(err => console.error('DB connection error:', err));
  
app.get('/api/user', async (req, res) => {
  const { email } = req.query;

  try {
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    res.json({
      name: user.name,
      email: user.email,
      points: user.points,
      badges: user.badges,
      questsCompleted: user.questsCompleted,
      redeemedRewards: user.redeemedRewards,
      thankYouNotes: user.thankYouNotes
    });
  } catch (err) {
    console.error('Error fetching user:', err);
    res.status(500).json({ error: 'Server error' });
  }
});
// File upload setup
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});
const upload = multer({ storage });
const cpUpload = upload.fields([
  { name: 'image', maxCount: 1 },
  { name: 'audio', maxCount: 1 }
]);

function extractKeywordsFromText(text) {
  const lowerText = text.toLowerCase();
  let item = '';
  let color = '';
  let locations = [];

  const itemWords = ['wallet', 'bag', 'phone', 'watch', 'keys', 'laptop', 'umbrella', 'id card', 'purse'];
  for (const word of itemWords) { if (lowerText.includes(word)) item = word; }

  const colorWords = ['black', 'white', 'red', 'blue', 'green', 'yellow', 'pink', 'brown', 'grey', 'orange', 'purple'];
  for (const word of colorWords) { if (lowerText.includes(word)) color = word; }

  const locationWords = ['majestic', 'railway', 'bus', 'mall', 'college', 'station', 'market', 'temple', 'theatre', 'hospital', 'metro'];
  locations = locationWords.filter(loc => lowerText.includes(loc));

  return { item, color, locations };
}

app.post('/api/report', cpUpload, async (req, res) => {
  console.log('🔔 Report API hit');
  try {
    console.log('Body:', req.body);
    console.log('Files:', req.files);
    const { item, color, location1, location2, location3, email, type } = req.body;
    const locationArr = [location1, location2, location3].filter(Boolean);

    let emotionResult = 'neutral'; // default

    // If audio uploaded, send to AssemblyAI for emotion detection
    if (req.files && req.files.audio && req.files.audio[0]) {
      console.log('Audio file received on server:', req.files.audio[0].originalname);

      const fs = require('fs');
      const axios = require('axios');
      const audioPath = req.files.audio[0].path;

      const uploadRes = await axios({
        method: 'post',
        url: 'https://api.assemblyai.com/v2/upload',
        headers: {
          authorization: process.env.ASSEMBLY_API_KEY,
          'transfer-encoding': 'chunked'
        },
        data: fs.createReadStream(audioPath)
      });
      console.log('AssemblyAI Upload URL:', uploadRes.data.upload_url);


      const audioUrl = uploadRes.data.upload_url;

      const transcriptRes = await axios.post(
        'https://api.assemblyai.com/v2/transcript',
        {
          audio_url: audioUrl,
          emotion_detection: true
        },
        {
          headers: {
            authorization: process.env.ASSEMBLY_API_KEY,
            'content-type': 'application/json'
          }
        }
      );

      const transcriptId = transcriptRes.data.id;

      // Polling for completion
      let status = 'processing';
      let finalRes;
      while (status !== 'completed' && status !== 'error') {
        console.log('Polling status:', status);

        await new Promise(resolve => setTimeout(resolve, 3000)); // wait 3s
        const check = await axios.get(`https://api.assemblyai.com/v2/transcript/${transcriptId}`, {
          headers: { authorization: process.env.ASSEMBLY_API_KEY }
        });
        status = check.data.status;
        finalRes = check.data;
      }
      if (status !== 'completed') {
  return res.status(500).json({ error: 'Transcription failed or timed out' });
}

      if (finalRes.emotion_scores && finalRes.emotion_scores.length > 0) {
  emotionResult = finalRes.emotion_scores[0].emotion;
  console.log('Detected Emotion:', emotionResult);
}

if (finalRes.text) {
  const { item: extractedItem, color: extractedColor, locations: extractedLocations } = extractKeywordsFromText(finalRes.text);

  // Only auto-fill if fields are missing in the form
  if (!req.body.item) req.body.item = extractedItem;
  if (!req.body.color) req.body.color = extractedColor;
  if (!req.body.location1 && !req.body.location2 && !req.body.location3 && extractedLocations.length) {
    req.body.location1 = extractedLocations[0] || '';
    req.body.location2 = extractedLocations[1] || '';
    req.body.location3 = extractedLocations[2] || '';
  }

console.log('Extracted from audio:', { extractedItem, extractedColor, extractedLocations });
console.log('Transcript text:', finalRes.text);
}
const locationArr = [req.body.location1, req.body.location2,req.body. location3].filter(Boolean);
    }


    const newItem = new Item({
      item,
      color,
      location: locationArr,
      image: req.files?.image?.[0] ? '/uploads/' + req.files.image[0].filename : '',
      email,
      type,
      emotion: emotionResult // ⬅️ add this
    });

    await newItem.save();

    // (matching + email logic remains same...)


    // Find matches with opposite type and same item, color, location
    const oppositeType = type === 'lost' ? 'found' : 'lost';

    const matches = await Item.find({
      item,
      color,
      location: { $in: locationArr },
      type: oppositeType,
      email: { $ne: email }  // exclude self
    });

    if (matches.length > 0) {
      console.log('Matches found:', matches.length);

      for (const match of matches) {
        const subjectToNewUser = type === 'lost'
          ? 'Good news! Your lost item may have been found'
          : 'Good news! Your found item may match a lost item';

        const messageToNewUser = `Hello,

We found a matching item for the ${type} item you reported:
Item: ${match.item}
Color: ${match.color}
Location: ${match.location.join(', ')}
Contact the other user at: ${match.email}

Please get in touch to confirm.

Thanks,
Team Item-Vaultnpm install mongodb@latest
`;

        await sendMatchEmail(newItem.email, subjectToNewUser, messageToNewUser);

        const subjectToMatchUser = oppositeType === 'lost'
          ? 'Potential match for lost item you reported'
          : 'Potential match for found item you reported';

        const messageToMatchUser = `Hello,

Someone reported an item that may match the item you ${oppositeType}:
Item: ${newItem.item}
Color: ${newItem.color}
Location: ${newItem.location.join(', ')}
Contact the other user at: ${newItem.email}

Please get in touch to confirm.

Thanks,
Team ITEM-VAULT `;

        await sendMatchEmail(match.email, subjectToMatchUser, messageToMatchUser);
      }

      return res.json({ match: true });
    }

    res.json({ match: false });

  } catch (err) {
    console.error('Error reporting item:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Email sending function
async function sendMatchEmail(to, subject, text) {
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.MAIL_USER,
      pass: process.env.MAIL_PASS
    }
  });

  try {
    await transporter.sendMail({
      from: process.env.MAIL_USER,
      to,
      subject,
      text
    });
    console.log(`Email sent to ${to}`);
  } catch (error) {
    console.error('Error sending email:', error);
  }
}

// Get all reports route
app.get('/api/reports', async (req, res) => {
  try {
    const items = await Item.find().sort({ date: -1 }); // newest first, 'date' field in schema
    res.json(items);
  } catch (err) {
    console.error('Failed to fetch reports:', err);
    res.status(500).json({ error: 'Server error while fetching reports' });
  }
});
// Import your User model (create it if not already)

// Add points to a user
app.post('/api/rewards/addPoints', async (req, res) => {
  const { email, points } = req.body;

  try {
    const user = await User.findOne({ email });
    if (!user) return res.status(404).send('User not found');

    user.points += points;

    // Badge logic
    if (user.points >= 1000 && !user.badges.includes('Trust Champion'))
      user.badges.push('Trust Champion');
    else if (user.points >= 500 && !user.badges.includes('Gold Guardian'))
      user.badges.push('Gold Guardian');
    else if (user.points >= 250 && !user.badges.includes('Silver Finder'))
      user.badges.push('Silver Finder');

    await user.save();
    res.json({ success: true, points: user.points, badges: user.badges });
  } catch (err) {
    console.error('Add points error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Leaderboard route
app.get('/api/rewards/leaderboard', async (req, res) => {
  try {
    const topUsers = await User.find()
      .sort({ points: -1 })
      .limit(10)
      .select('name email points badges');
    res.json(topUsers);
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Redeem reward route
app.post('/api/rewards/redeem', async (req, res) => {
  const { email, rewardName, pointCost } = req.body;

  try {
    const user = await User.findOne({ email });
    if (!user || user.points < pointCost)
      return res.status(400).send('Not enough points');

    user.points -= pointCost;
    user.redeemedRewards.push(rewardName);
    await user.save();

    res.json({
      success: true,
      rewards: user.redeemedRewards,
      points: user.points
    });
  } catch (err) {
    console.error('Redeem error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});
// ✅ Get completed quests for a user
app.get('/api/user/quests', async (req, res) => {
  const { email } = req.query.email;

  try {
    const user = await User.findOne({ email });
    if (!user) return res.status(404).send('User not found');

    res.json({ completed: user.questsCompleted || [] });
  } catch (err) {
    console.error('Error fetching quests:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ✅ Mark a quest as completed
app.post('/api/user/quests/complete', async (req, res) => {
  const { email, questId } = req.body;

  try {
    const user = await User.findOne({ email });
    if (!user) return res.status(404).send('User not found');

    // Add questId if not already present
    if (!user.questsCompleted.includes(questId)) {
      user.questsCompleted.push(questId);
      await user.save();
    }
 res.json({ completed: user.questsCompleted });
  } catch (err) {
    console.error('Error completing quest:', err);
    res.status(500).json({ error: 'Server error' });
  }
});
  // ✅ Confirm a matched item and complete q3 quest
app.post('/api/confirm-match', async (req, res) => {
  const { email } = req.body;

  try {
    const user = await User.findOne({ email });
    if (!user) return res.status(404).send('User not found');

    // Mark q3 as completed
    if (!user.questsCompleted.includes('q3')) {
      user.questsCompleted.push('q3');
      user.points += 75;

      // Badge logic (reuse from rewards route)
      if (user.points >= 1000 && !user.badges.includes('Trust Champion'))
        user.badges.push('Trust Champion');
      else if (user.points >= 500 && !user.badges.includes('Gold Guardian'))
        user.badges.push('Gold Guardian');
      else if (user.points >= 250 && !user.badges.includes('Silver Finder'))
        user.badges.push('Silver Finder');

      await user.save();
    }

    res.json({ success: true, message: 'Quest q3 completed and points awarded!' });
  } catch (err) {
    console.error('Error in /api/confirm-match:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// 🔍 Debug: Get user info by email


app.listen(3000, () => {console.log('Server running at http://localhost:3000')});
