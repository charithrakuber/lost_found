
const mongoose = require('mongoose');

const itemSchema = new mongoose.Schema({
  item: String,
  type: String, // lost or found
  color: String,
  location : [String],
  /*location1:String,
  location2:String,
  location3:String,*/
  image: String,
  audio: String, 
  email: String,
  emotion: {
    type: String,
    default: "neutral"  // detected emotion like "sadness", "anger", etc.
  },
  date: { type: Date, default: Date.now }
});
const Item = mongoose.model('Item', itemSchema);

module.exports = Item; 