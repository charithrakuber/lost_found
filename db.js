// db.js
require('dotenv').config(); 
const mongoose = require('mongoose');
 // to read from .env file

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);/*, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });*/
    console.log('MongoDB connected successfully');
  } catch (error) {
    console.error('MongoDB connection failed:', error.message);
    process.exit(1); // exit the app if connection fails
  }
};

module.exports = connectDB;//