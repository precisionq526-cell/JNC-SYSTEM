import type { Metadata } from 'next'
import Link from 'next/link'
import { ShopHeader } from '@/components/shop/shop-header'
import { ShopFooter } from '@/components/shop/shop-footer'
import styles from './privacy.module.css'

export const metadata: Metadata = {
  title: 'Privacy Policy | JNC System',
  description: 'How JNC System uses order information, uploaded files and Google Drive conversion for JandC Internet Cafe and Services.',
}

export default function PrivacyPage() {
  return <div className="shop-shell">
    <a className="skip-link" href="#privacy-policy">Skip to privacy policy</a>
    <ShopHeader />
    <main id="privacy-policy" className={'shop-main ' + styles.page}>
      <article className={styles.policy}>
        <header>
          <p className={styles.eyebrow}>JNC System · JandC Internet Cafe and Services</p>
          <h1>Privacy Policy</h1>
          <p className={styles.updated}>Updated November 3, 2026</p>
          <p>JNC System is the online ordering service operated by JandC Internet Cafe and Services. This page explains how information is used when you upload, edit, preview, submit or collect a printing order.</p>
        </header>

        <section aria-labelledby="information-collected">
          <h2 id="information-collected">Information used by the service</h2>
          <p>We process the files you select, their names and print settings, edits you save, and the previews and page information needed to calculate a quote. An online order also includes your name, email address, phone number, pickup details and any notes you provide. Online payment requests include the payment reference and receipt you attach.</p>
          <p>The service keeps order status, payment review, pickup verification and print activity records so staff can fulfill requests, resolve problems and avoid duplicate printing. A pickup ticket contains a signed QR code; keep your ticket and private order link to yourself.</p>
        </section>

        <section aria-labelledby="file-previews">
          <h2 id="file-previews">Uploads, editing and previews</h2>
          <p>Your browser can keep draft details, selected files and saved edits in its local storage so you can resume a request. Creating a cloud preview or quote can upload your selected files before you confirm the final order. Photo and document editing controls operate inside this service; saving an edit creates an updated file for the order.</p>
          <p>Submitted documents and payment proofs are stored in private cloud storage and may be downloaded to the shop PC for processing and recovery. Authorized shop staff can access the information needed to review payments, print your files and verify collection.</p>
        </section>

        <section aria-labelledby="google-conversion">
          <h2 id="google-conversion">Google Drive and Office document conversion</h2>
          <p>When cloud conversion is used, a Word, Excel or PowerPoint file is sent to Google Drive under the shop's authorized Google account. A temporary Google Docs, Sheets or Slides copy is created and exported as PDF. The PDF is used for your print preview, page analysis, quote and printing.</p>
          <p>The shop integration requests the <code>drive.file</code> permission, which limits access to files created by or explicitly used with this integration. It does not request access to unrelated Drive files. The customer ordering flow does not request access to a customer's Google account or Gmail, and customers do not need to sign in to Google to place an order.</p>
          <p>The integration attempts to delete the temporary Google copy after conversion. A scheduled cleanup can remove copies left by interrupted requests. Converted PDFs are cached in private storage so the same rendering can be reused without repeatedly sending the source to Google.</p>
          <p>Google API data is used only for the document conversion, preview, pricing and printing features described here. We do not use it to train AI models, serve advertisements or sell information to advertisers. Google's own processing is also subject to its <a href="https://policies.google.com/privacy">Privacy Policy</a> and the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>.</p>
        </section>

        <section aria-labelledby="service-providers">
          <h2 id="service-providers">Service providers and access</h2>
          <p>The online deployment uses Vercel to host the website, Supabase for authentication, order records and private file storage, Google for Office conversion, and the configured email provider to deliver order and pickup messages. Information is sent to these providers as needed to supply those features. Physical printing and shop recovery records are handled on the shop PC.</p>
          <p>Private upload and download links are limited in scope and duration. Staff controls require administrator authentication. A person who can access your browser profile, saved draft or private ticket may be able to see that information, so clear saved browser data after using a shared device.</p>
        </section>

        <section aria-labelledby="retention">
          <h2 id="retention">Retention and deletion</h2>
          <p>Temporary staging uploads and generated preview responses are scheduled for routine cleanup. Cached Office PDFs are eligible for cleanup after 30 days. Actual removal depends on the maintenance service running successfully.</p>
          <p>Files linked to orders, payment proofs, transaction records and shop recovery copies are retained separately. Temporary-file cleanup does not automatically delete these records. They may be needed to complete a request, address a dispute or recover an interrupted print. Contact the shop to ask what remains associated with your order and request its removal.</p>
        </section>

        <section aria-labelledby="privacy-choices">
          <h2 id="privacy-choices">Your choices and requests</h2>
          <p>You can upload a PDF you exported yourself instead of using Google Office conversion. You can correct your draft before submission, clear saved browser data, or contact the shop about access, corrections or deletion of information associated with an order.</p>
          <p>The shop account owner can revoke the Google connection through <a href="https://myaccount.google.com/connections">Google Account connections</a>. Revocation stops new Google conversions but does not itself remove order records or PDFs already stored by the service.</p>
        </section>

        <section aria-labelledby="privacy-contact">
          <h2 id="privacy-contact">Contact and updates</h2>
          <p>For privacy questions or order-related data requests, contact JandC Internet Cafe and Services at <a href="mailto:precisionq526@gmail.com">precisionq526@gmail.com</a>. Include the order number when available; do not send passwords or Google authorization tokens.</p>
          <p>Updates to these data practices will be reflected on this page. Any new use of Google data outside the purposes described here requires an updated disclosure and the necessary authorization.</p>
        </section>
        <Link className="button button-outline" href="/order">Return to ordering</Link>
      </article>
    </main>
    <ShopFooter />
  </div>
}
