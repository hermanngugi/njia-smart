import { createFileRoute } from "@tanstack/react-router";
import { LEGAL, LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/privacy")({
  head: () => ({ meta: [{ title: "Privacy Policy – Njia Smart" }] }),
  component: Privacy,
});

function Privacy() {
  return (
    <LegalPage title="Privacy Policy">
      <p>
        {LEGAL.app} is the internal office system of {LEGAL.firm} ("we", "us"), Certified Public
        Accountants of Kenya. This policy explains what information the system holds, why, and
        the choices you have. We handle personal data in line with the Kenya Data Protection Act,
        2019.
      </p>

      <h2>Who this covers</h2>
      <ul>
        <li>Our staff, who sign in to the system.</li>
        <li>Our clients, whose records we keep in order to provide audit, tax, accounting and advisory services.</li>
      </ul>

      <h2>Information we collect</h2>
      <ul>
        <li>Staff: name, work email, role, and activity in the system.</li>
        <li>Clients: business or personal name, contact details, KRA PIN, engagement details, documents supplied to us, invoices and payments.</li>
        <li>Emails we send to clients through the system, kept as a record of what was sent.</li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>To deliver the services our clients engage us for.</li>
        <li>To invoice, record payments and keep our accounts.</li>
        <li>To communicate with clients about their work, documents, invoices and receipts.</li>
        <li>To meet legal, tax and professional obligations.</li>
      </ul>

      <h2>QuickBooks Online</h2>
      <p>
        Our accountants can connect the firm's own QuickBooks Online company to {LEGAL.app}. If
        a Director or Admin connects it:
      </p>
      <ul>
        <li>We request access to the QuickBooks accounting data of that one company only (the "accounting" permission).</li>
        <li>Invoices, payments and customer details raised in {LEGAL.app} are sent to QuickBooks, and invoice and payment records are read back so the two can be compared and reconciled.</li>
        <li>Access tokens are stored encrypted on the server and are never shown in the browser.</li>
        <li>We do not sell QuickBooks data, use it for advertising, or share it with anyone other than the service providers listed below.</li>
        <li>You can disconnect at any time from Accounts → QuickBooks in the system, or from your Intuit account. Disconnecting revokes our access and removes the copied QuickBooks data from {LEGAL.app}.</li>
      </ul>

      <h2>Who we share it with</h2>
      <p>We use these service providers to run the system, and share only what each needs:</p>
      <ul>
        <li>Supabase – database and sign-in.</li>
        <li>Vercel – hosting of the application.</li>
        <li>Resend – delivery of emails sent from the system.</li>
        <li>Intuit QuickBooks – only if connected, as described above.</li>
      </ul>
      <p>We may also disclose information where the law requires it, for example to the Kenya Revenue Authority.</p>

      <h2>Where it is stored and for how long</h2>
      <p>
        Data is stored with the providers above, which may process it outside Kenya under
        appropriate safeguards. We keep client records for as long as needed to serve the client
        and to meet statutory record-keeping periods, then delete or anonymise them.
      </p>

      <h2>Security</h2>
      <p>
        Access is limited by role and, for many staff, to the clients assigned to them. Data is
        encrypted in transit. Sign-in is required for all client information.
      </p>

      <h2>Your rights</h2>
      <p>
        You may ask to see, correct or delete your personal data, object to its use, or withdraw
        consent where we rely on it. Contact us at the address below. You may also complain to the
        Office of the Data Protection Commissioner of Kenya.
      </p>

      <h2>Changes</h2>
      <p>We will update this page when our practices change and show the date above.</p>

      <h2>Contact</h2>
      <p>
        {LEGAL.firm}
        <br />
        {LEGAL.address}
        <br />
        Email: <a className="underline" href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a> · Tel: {LEGAL.phone}
      </p>
    </LegalPage>
  );
}
