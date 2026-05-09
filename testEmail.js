require("dotenv").config();
const nodemailer = require("nodemailer");

async function testEmail() {
  try {
    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true, // SSL
      auth: {
        user: process.env.MAIL_USER,
        pass: process.env.MAIL_PASS
      }
    });

    let info = await transporter.sendMail({
      from: `"Item Vault Test" <${process.env.MAIL_USER}>`,
      to: process.env.MAIL_USER,  // send to yourself first
      subject: "Test Email from Node.js",
      text: "Hello! 🎉 This is a test email to confirm Gmail config works."
    });

    console.log("✅ Test email sent:", info.messageId);
  } catch (err) {
    console.error("❌ Failed to send test email:", err);
  }
}

testEmail();
