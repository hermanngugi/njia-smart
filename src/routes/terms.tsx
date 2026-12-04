import { createFileRoute } from "@tanstack/react-router";
import { LEGAL, LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/terms")({
  head: () => ({ meta: [{ title: "End-User License Agreement – Njia Smart" }] }),
  component: Terms,
});

function Terms() {
  return (
    <LegalPage title="End-User License Agreement">
      <p>
        This agreement is between {LEGAL.firm} ("we", "us") and each person who uses {LEGAL.app}
        ("you"). By signing in or connecting a service to {LEGAL.app}, you accept these terms.
      </p>

      <h2>1. Licence</h2>
      <p>
        {LEGAL.app} is licensed, not sold. We grant you a limited, non-exclusive,
        non-transferable, revocable right to use it for the work of {LEGAL.firm} and its clients.
        You may not copy, resell, reverse-engineer or provide access to anyone we have not
        authorised.
      </p>

      <h2>2. Who may use it</h2>
      <p>
        Accounts are issued to staff of {LEGAL.firm}. Your access depends on your role. You are
        responsible for keeping your password confidential and for activity under your account.
      </p>

      <h2>3. Acceptable use</h2>
      <ul>
        <li>Use client information only for the purpose it was given to us.</li>
        <li>Do not attempt to bypass access controls or view records you are not assigned to.</li>
        <li>Do not send misleading, unlawful or unsolicited emails through the system.</li>
        <li>Do not upload malicious code or interfere with the system.</li>
      </ul>

      <h2>4. Third-party services</h2>
      <p>
        {LEGAL.app} can connect to third-party services such as Intuit QuickBooks Online. Your use
        of those services is governed by their own terms. Connecting is optional and can be
        removed at any time. We are not responsible for outages or changes in a third-party
        service.
      </p>

      <h2>5. Your data</h2>
      <p>
        Information in {LEGAL.app} remains the property of {LEGAL.firm} or its clients. How we
        handle it is described in our <a className="underline" href="/privacy">Privacy Policy</a>.
      </p>

      <h2>6. No warranty</h2>
      <p>
        {LEGAL.app} is provided "as is". Figures, reconciliations and drafts it produces must be
        checked by a qualified person before being relied on. We do not warrant that it will be
        uninterrupted or error-free.
      </p>

      <h2>7. Limitation of liability</h2>
      <p>
        To the extent permitted by law, we are not liable for indirect or consequential loss
        arising from use of {LEGAL.app}. Nothing here limits liability that cannot be limited by
        law.
      </p>

      <h2>8. Suspension and ending</h2>
      <p>
        We may suspend or end access at any time, for example when a staff member leaves or these
        terms are broken. Sections that by nature continue (data, liability) survive ending.
      </p>

      <h2>9. Changes</h2>
      <p>We may update these terms. Continued use after an update means you accept it.</p>

      <h2>10. Governing law</h2>
      <p>These terms are governed by the laws of Kenya.</p>

      <h2>Contact</h2>
      <p>
        {LEGAL.firm}, {LEGAL.address}. Email:{" "}
        <a className="underline" href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a>
      </p>
    </LegalPage>
  );
}
