import dotenv from 'dotenv'
import nodemailer from 'nodemailer'

dotenv.config({ path: '.env.local', quiet: true })
const user = process.env.SMTP_USER?.trim() || 'precisionq526@gmail.com'
const pass = process.env.SMTP_PASS?.replace(/\s/g,'')
const port = Number(process.env.SMTP_PORT || 465)
if (!pass) {
  console.error('SMTP_PASS is empty. Configure the Gmail App Password privately in .env.local.')
  process.exitCode = 1
} else if (![465,587].includes(port)) {
  console.error('Use TLS port 465 or STARTTLS port 587.')
  process.exitCode = 1
} else {
  const transport = nodemailer.createTransport({ host:process.env.SMTP_HOST || 'smtp.gmail.com', port, secure:port===465, requireTLS:true,
    auth:{user,pass}, connectionTimeout:10000, greetingTimeout:10000, socketTimeout:20000 })
  try {
    await transport.verify()
    console.log('SMTP authentication verified for '+user+'. No email was sent.')
  } catch (error) {
    console.error('SMTP authentication could not be verified ('+(error.code || 'UNKNOWN')+'). Check the App Password, 2-Step Verification and connection.')
    process.exitCode = 1
  } finally { transport.close() }
}
