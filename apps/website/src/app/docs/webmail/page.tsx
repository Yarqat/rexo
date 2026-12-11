import { A, Callout, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Webmail and mail apps: IMAP and SMTP settings",
  description:
    "Use Rexo.email webmail in the browser, and set up Apple Mail, Outlook, Thunderbird, iPhone and Android with the right IMAP and SMTP settings: port 993 SSL, port 465 SSL or 587 STARTTLS, full address as username. App passwords for mail apps and passkeys for webmail sign-in.",
  path: "/docs/webmail",
});

export default function Webmail() {
  return (
    <DocPage
      href="/docs/webmail"
      title="Webmail and mail apps"
      lede="Every mailbox can be read in the browser at https://<your hostname>/, and in any phone or desktop mail app that speaks IMAP and SMTP."
    >
      <H2 id="sign-in">Signing in to webmail</H2>
      <P>
        Open <Mono>https://mail.example.org/</Mono> (your server&apos;s hostname) and sign in with the{" "}
        <strong>full email address</strong> and the mailbox&apos;s password. You stay signed in for 12 hours after your
        last activity, also across browser restarts. Sign out from the gear menu at the bottom of the folder list.
      </P>
      <List
        items={[
          "People cannot reset their own password. Whoever manages the mail sets a new one in the admin panel (Mailboxes, Manage, Set new password).",
          "After 8 wrong passwords for one address within 15 minutes, sign-in waits for a few minutes before trying again.",
          "A mailbox whose sign-in has been switched off is refused with the same message as a wrong password.",
          <>If you have added a <A href="#passkeys">passkey</A>, webmail asks for it after the password.</>,
        ]}
      />

      <H2 id="areas">Mail, Calendar and Contacts</H2>
      <P>
        Webmail has three areas: Mail, Calendar and Contacts. Switch between them with the area switcher at the top of
        the folder list. Your calendar and address book sync with the apps on your phone and computer; see{" "}
        <A href="/docs/calendar-contacts">Calendar and contacts</A>. The rest of this page is about mail.
      </P>

      <H2 id="features">What webmail does today</H2>
      <Table
        head={["Area", "What you can do"]}
        rows={[
          ["Folders", "Inbox, Drafts, Sent, Archive, Junk and Trash, with unread counts. Create, rename and delete your own folders. Empty Junk and Trash."],
          ["Reading", "Conversations grouped by reply, 50 messages per page. HTML mail is shown safely with scripts disabled. Remote images are blocked until you choose Load images for that message, so senders cannot tell you opened it. Pictures sent inside the message itself show straight away. Attachments download with a click."],
          ["Writing", "Rich text or plain text, To, Cc and Bcc, up to 100 recipients, with address suggestions as you type. Pictures can go in the text. Drafts save themselves a few seconds after you stop typing. Reply, Reply all and Forward, with attachments carried over. Undo send gives you a few seconds to change your mind."],
          ["Attachments", "Up to 17 MB in total per message, pictures in the text included, by the paperclip or drag and drop. The server accepts messages up to 25 MB; the gap leaves room for the way attachments are encoded."],
          ["Organising", "Archive, delete to Trash, move to a folder, star, mark read or unread, on one message or a selection, each with Undo for 10 seconds. Delete for good in Trash asks first and cannot be undone."],
          ["Spam", "Report as junk moves a message to Junk; Not junk moves it back. Both teach the spam filter."],
          ["Search", "Searches the current folder or all your mail on the server. More search options: from, to, subject, message text, dates, unread only, starred only."],
          ["Contacts", <>Addresses from your address book are suggested as you type a recipient, along with people you have written to. See <A key="c" href="/docs/calendar-contacts#contacts">Contacts</A>.</>],
          ["AI drafting", <>When your administrator has switched it on for your domain: Draft with AI, Improve, Shorter, More formal and saved answers, under the message while you write. You review every draft and send it yourself. See <A key="ai" href="/docs/ai-drafting">AI drafting</A>.</>],
          ["Settings", "Your name as people see it, a plain-text signature, theme (match device, light or dark), comfortable or compact list, undo send, delegation, the settings for mail apps, app passwords, passkeys, and the address for syncing your calendar and contacts."],
          ["Automatic reply", "An out-of-office message with optional first and last days, sent at most once every few days to each person. See below."],
          ["Filters", "Rules that move, mark, star, forward or delete incoming mail, in the order you choose. Make one from any message with the filter button above it. See below."],
          ["Shared mailboxes", "Shared mailboxes you are a member of, and colleagues' mailboxes delegated to you, appear in the folder list under their own name."],
          ["Sending from", "When you may send from another address (an alias, a shared mailbox, or a colleague who made you a delegate), choose it in the From menu when writing. Only addresses you have been given appear there."],
          ["Moderation", "If you moderate a group, Moderation lists the messages waiting for you, with Release and Decline."],
          ["Keyboard", <>Press <Mono key="k">?</Mono> for the shortcuts: J and K to move, C to write, R to reply, E to archive, Z to undo, / to search, G then I for the inbox, and more.</>],
          ["Phones", "One pane with a folder drawer on a phone, two on a tablet, three on a wide screen."],
        ]}
      />
      <P>New mail is checked every minute, and the browser tab shows the unread count. There are no push notifications.</P>

      <H2 id="delivery-status">Delivery and read status</H2>
      <P>
        In <strong>Sent</strong>, each message shows a small mark: delivered, delayed, not delivered to someone, or a
        read receipt received. Open the message to see every recipient on its own line:
      </P>
      <Table
        head={["Status", "What it means"]}
        rows={[
          ["Sent", "The server has the message and has not tried to deliver it yet, or the result is not in yet. This normally changes within seconds."],
          ["Delivered to their server", "The recipient's mail server accepted the message, at the time shown. What it does next (inbox or spam folder) is up to that server."],
          ["Delivered", "The recipient has a mailbox on this server and the message is in it."],
          ["Delayed", "Their server could not take it yet. The reason is given in plain words, and Rexo keeps trying by itself for up to five days. Details shows the server's own words."],
          ["Bounced", "Their server refused the message, or Rexo gave up after five days. The reason says what to fix, such as a mistyped address. You also get a notice by email."],
          ["Read", "The recipient sent a read receipt, at the time shown."],
        ]}
      />
      <P>
        Delivery results come from the mail server itself, so they cover mail sent from phone and desktop apps too, and
        each mailbox only ever sees its own messages. They are kept for 30 days unless the server owner changes that.
      </P>
      <H3 id="read-receipts">Read receipts</H3>
      <List
        items={[
          <>When writing, press the envelope with a tick at the bottom of the window and choose <strong>Ask for a read receipt</strong>. The recipient&apos;s mail app may ask them first, and many never send one, so no receipt does not mean unread.</>,
          <>When a message you received asks for a receipt, a note above it offers <strong>Send receipt</strong> or <strong>Don&apos;t send</strong>. Nothing is ever sent unless you press Send receipt, and you are not asked again for that message.</>,
          "Receipts that arrive are matched to the message you sent and shown as Read. They are looked for in your Inbox; a receipt a filter moved elsewhere is not found.",
        ]}
      />
      <H3 id="opened-signal">Tracking opens and link clicks (approximate)</H3>
      <P>
        Also in that menu, for formatted (rich text) messages: <strong>Track</strong> lets you see when a message you
        send is opened, when its links are clicked, or both. It is off unless you tick it, for each message. You can
        make it start ticked in <strong>Settings</strong>. If the server owner has switched either kind off, it is not
        offered.
      </P>
      <List
        items={[
          "Opens: a tiny invisible image is added to the message. Each time the recipient's mail app loads it counts as an open.",
          "Link clicks: each web link in the message goes through this server first, which counts the click and then opens the page straight away. Email, phone and unsubscribe links are never changed, and at most 200 links per message are tracked.",
          "Only the copy that is sent is changed. The copy in your Sent folder keeps the original links and has no image.",
          "Your Sent list shows how often each tracked message was opened and its links clicked. Open the message for its Tracking panel: a timeline, each link with its clicks, and the kind of app used (computer, phone, web mail).",
          "Only you see the tracking of messages you sent. Other people in your organisation, including administrators, see at most the totals in the message trace.",
          "No one's address or device details are kept: only the time, a rough kind of app, and a scrambled code for their network, used to count how many different places opened it. Tracking is deleted with the delivery results, after 30 days unless the server owner changes that.",
        ]}
      />
      <Callout title="Treat it as a rough guide">
        Many mail apps block images until the reader allows them, so a message can be read without ever showing as
        opened. Others load every image on their own as soon as the message arrives, and some mail services check
        links before the reader sees them, so a message can show as opened or clicked when nobody has looked. Opens and
        clicks that look like this (within 30 seconds of delivery, or from a known image service) are marked
        &quot;may be automatic&quot;. Webmail itself blocks such images in mail you receive, until you choose Load
        images.
      </Callout>

      <H3 id="not-yet">Not in webmail yet</H3>
      <P>
        Changing your own password and seeing your storage usage are not in this release.
      </P>

      {/* sharing */}
      <H2 id="shared">Shared mailboxes and delegation</H2>
      <P>
        A shared mailbox such as <Mono>support@example.org</Mono> appears in your folder list once an administrator
        makes you a member. What you can do in it depends on your rights: Read lets you open and mark messages, Write
        also lets you move and delete them, and Send as or Send on behalf adds the address to your From menu. With Send
        on behalf, recipients see your name as well as the shared address.
      </P>
      <P>
        To let a colleague read your mailbox or send on your behalf, open <strong>Settings</strong>,{" "}
        <strong>Delegation</strong>, type their address and tick what they may do. Only mailboxes in your
        organisation can be chosen. See <A href="/docs/sharing">Shared mailboxes and groups</A> for the details,
        including how these mailboxes appear in phone and desktop mail apps.
      </P>


      {/* Pictures, suggestions, search across folders, undo and undo send */}
      <H2 id="pictures">Pictures in a message</H2>
      <P>
        In a rich-text message, put a picture in the text with the picture button in the formatting bar, by pasting
        it, or by dragging it onto the text where you want it. It goes out as part of the message, so the person you
        write to sees it without having to load anything. Files that are not pictures, or that you drop outside the
        text, are attached as usual.
      </P>
      <List
        items={[
          "PNG, JPEG, GIF and WebP pictures can go in the text. Other kinds of image are attached as files.",
          "Very large photos (over 1 MB, or wider or taller than 2000 pixels) are made smaller before they upload, which keeps the message quick to send and to open. Animated GIFs are left as they are.",
          "Pictures count towards the same total as attachments. A picture that would go over the limit is not added, and the message says how much room is left.",
          "To remove a picture, delete it from the text like any other character.",
          "Plain-text messages cannot show pictures; switching a message to plain text leaves them out.",
          "Pictures inside messages you receive show straight away, because they are part of the message. Only pictures fetched from other websites wait for Load images.",
        ]}
      />

      <H2 id="suggestions">Address suggestions</H2>
      <P>
        As you type in To, Cc or Bcc, webmail suggests addresses. People you have written to come first, with the most
        recent and most frequent at the top; people who have written to you follow. Use the arrow keys and Enter, or
        click, to pick one, and Escape to close the list. Suggestions come from the senders and recipients of mail in
        your Sent folder, Inbox and Archive; the message text is never read. They are kept up to date by themselves
        as new mail arrives and as you send.
      </P>

      <H2 id="search-all">Searching all mail</H2>
      <P>
        Once you have searched, choose <strong>All mail</strong> above the results (or under More search options) to
        search every folder you follow at once. Results are newest first, and each one shows which folder it is in.
        Trash and Junk are left out unless you tick <strong>Include Trash and Junk</strong>. In a very large mailbox
        the newest 1,000 matches per folder are shown; add more words to narrow the search.
      </P>

      <H2 id="undo">Undo</H2>
      <P>
        After you archive, delete to Trash, move, mark as read or unread, or star a message, a note at the bottom of
        the screen offers <strong>Undo</strong> for 10 seconds. Undo puts back exactly what changed: messages return to
        the folder they came from, and only the messages that the action really changed get their old state back. You
        can also press <Mono>Z</Mono>.
      </P>

      <H3 id="undo-send">Undo send</H3>
      <P>
        When you send, the message waits for a few seconds before it goes, with a countdown at the bottom of the
        screen. Choose <strong>Undo</strong> (or press <Mono>Z</Mono>) to stop it and open it again for changes, or{" "}
        <strong>Send now</strong> to skip the wait. If you are already writing another message, an undone message is
        put in Drafts instead.
      </P>
      <List
        items={[
          "The wait is set in Settings, under Undo send: off, 5, 10, 20 or 30 seconds. It starts at 10 seconds.",
          "The message waits on the server, not in your browser. Closing the page or losing your connection does not stop it, and reloading the page shows the countdown again.",
          "A message is never sent twice. If something goes wrong while it is being sent, it is listed at the bottom of the screen with what happened, and you can open it, fix it and send it again.",
        ]}
      />

      <H2 id="apps">Mail app settings</H2>
      <P>
        In webmail, <strong>Settings</strong> has a &quot;Set up a mail app&quot; card with these values filled in for
        your server, each with a copy button. They are the same for every mailbox:
      </P>
      <Table
        head={["", "Server", "Port", "Security"]}
        rows={[
          ["Incoming mail (IMAP)", <Mono key="1">mail.example.org</Mono>, "993", "SSL/TLS"],
          ["Outgoing mail (SMTP)", <Mono key="2">mail.example.org</Mono>, "465", "SSL/TLS"],
          ["Outgoing, alternative", <Mono key="3">mail.example.org</Mono>, "587", "STARTTLS"],
        ]}
      />
      <List
        items={[
          <><strong>Username</strong>: the full email address, such as <Mono>hana@example.org</Mono>, for both incoming and outgoing.</>,
          <><strong>Password</strong>: an <A href="#app-passwords">app password</A> made for this app, or the mailbox&apos;s own password if your organisation allows it. Outgoing mail needs sign-in too (&quot;my outgoing server requires authentication&quot;), with the same password.</>,
          <>Use your server&apos;s hostname, not your domain, unless the two are the same.</>,
          "Choose IMAP, not POP. POP is not offered.",
          "Unencrypted connections are refused: passwords only travel over encrypted connections.",
        ]}
      />
      <Callout title="If the app complains about the certificate">
        A trusted certificate is issued automatically once the hostname points to the server. Until then the server
        uses a temporary one that apps warn about. Run <Mono>sudo rexo status</Mono> to see which is in use.
      </Callout>

      <H2 id="app-passwords">App passwords for mail apps</H2>
      <P>
        An app password is a separate password for one mail app, such as the mail app on your phone or on your laptop.
        Each app gets its own, so if a phone is lost or sold you switch off that one password and every other app
        keeps working. Your mailbox password stays private to webmail.
      </P>
      <H3 id="app-password-create">Making one</H3>
      <List
        ordered
        items={[
          <>In webmail, open <strong>Settings</strong> and go to <strong>App passwords</strong>.</>,
          <>Give it a name you will recognise later, such as &quot;Phone&quot; or &quot;Office laptop&quot;, and create it.</>,
          <>The password is shown once, in the form <Mono>abcd-efgh-ijkl-mnop</Mono>. Copy it into the mail app&apos;s password field for both incoming and outgoing mail, exactly as shown, dashes included. The user name stays your full email address.</>,
          "Close the window. The password cannot be shown again; if you lose it, make a new one and revoke the old one.",
        ]}
      />
      <List
        items={[
          "A mailbox can have up to 20 app passwords.",
          <><strong>Revoke</strong> next to a password stops it working straight away. The app that used it will ask for a password again.</>,
          "Changing the mailbox password stops every app password of that mailbox working, so a password someone else learned cannot leave a way in behind it. Make new app passwords after a password change; the old ones are marked as stopped.",
          "Whoever manages your mail can also see the names of your app passwords and revoke them from the admin panel. Nobody can see the passwords themselves.",
        ]}
      />
      <H3 id="require-app-passwords">When your organisation requires app passwords</H3>
      <P>
        An administrator can turn on <strong>Require app passwords for mail apps</strong> for the whole organisation.
        From then on the mailbox password works only for signing in to webmail; mail apps, and any program that sends
        mail through the server, must use an app password. Mail apps that were set up with the mailbox password will
        start asking for a password: make an app password for each one and enter it there.
      </P>

      <H2 id="passkeys">Passkeys</H2>
      <P>
        A passkey is a sign-in key kept by your phone, computer or a security key, unlocked with your fingerprint, face
        or device PIN. In webmail it is a second step after your password: someone who learns your password still
        cannot open webmail without your device.
      </P>
      <List
        ordered
        items={[
          <>In webmail, open <strong>Settings</strong> and go to <strong>Passkeys</strong>.</>,
          <>Choose to add a passkey, give it a name such as &quot;My phone&quot;, and follow what your browser or device asks.</>,
          "Next time you sign in, enter your address and password as usual. Webmail then asks for your passkey; confirm it on your device.",
        ]}
      />
      <List
        items={[
          "Add a passkey on each device you use, or a security key you keep safe, so losing one device does not lock you out. If every passkey is lost, ask whoever manages your mail for help.",
          "Removing a passkey asks for your mailbox password.",
          "Passkeys need the server to be reached by its name over https, and a reasonably recent browser.",
        ]}
      />
      <Callout title="Why webmail still asks for your password">
        Webmail opens your mailbox on the mail server with your password, so it needs it at every sign-in; a passkey
        on its own cannot open the mailbox. The password is kept encrypted on the server for the length of your
        session and never sent back to the browser. Mail apps do not use passkeys, so if your password alone still
        works in a mail app, a passkey protects webmail only. To make the passkey count everywhere, ask your
        administrator to turn on <strong>Require app passwords for mail apps</strong>: then your password works only
        in webmail, where the passkey is also needed.
      </Callout>

      <H3 id="apple">Apple Mail on a Mac, and iPhone or iPad</H3>
      <List
        ordered
        items={[
          "Mac: Mail, then Mail menu, Add Account, Other Mail Account. iPhone or iPad: Settings, Apps, Mail, Mail Accounts, Add Account, Other, Add Mail Account.",
          "Enter your name, the full email address and the password.",
          "If it asks for more, choose IMAP and enter the hostname as both the incoming and outgoing server, with the full address as the username for both.",
          "If it still cannot connect, open the account's server settings and set the ports by hand: 993 with SSL for incoming, 465 with SSL (or 587) for outgoing.",
        ]}
      />
      <P>Menu names move between Apple versions; look for adding an &quot;Other&quot; mail account.</P>

      <H3 id="outlook">Outlook</H3>
      <List
        ordered
        items={[
          "Add an account and enter the email address. Open the advanced options and choose to set the account up manually.",
          "Choose IMAP as the account type.",
          "Incoming: the hostname, port 993, encryption SSL/TLS. Outgoing: the hostname, port 465 with SSL/TLS, or 587 with STARTTLS.",
          "Enter the password. If Outlook asks for a separate outgoing user name, use the full address again.",
        ]}
      />

      <H3 id="thunderbird">Thunderbird</H3>
      <List
        ordered
        items={[
          "Add a new email account and enter your name, the full address and the password.",
          "If Thunderbird does not find the settings by itself, choose Configure manually.",
          "Incoming: IMAP, the hostname, port 993, SSL/TLS, normal password. Outgoing: SMTP, the hostname, port 465 with SSL/TLS (or 587 with STARTTLS), normal password.",
          "Username: the full address, for both.",
        ]}
      />

      <H3 id="android">Android</H3>
      <P>
        In Gmail or another mail app on Android, add an account of type &quot;Other&quot; and choose Personal (IMAP).
        Enter the full address and password, then the hostname with port 993 and SSL/TLS for incoming, and port 465 with
        SSL/TLS (or 587 with STARTTLS) for outgoing. Keep &quot;Require sign-in&quot; on for outgoing mail.
      </P>

      <H2 id="limits">Sending limits</H2>
      <List
        items={[
          "Each mailbox can send a burst of up to 100 messages, then about 200 an hour. A message over the limit is held back with a temporary error, and the mail app tries again later, so nothing is lost.",
          "A message can be up to 25 MB, attachments included after encoding.",
          "You can send from the mailbox's own address, from an alias that delivers straight to the mailbox, and from shared or delegated mailboxes you have Send as or Send on behalf for. Other From addresses are refused.",
          "A domain must be verified before its mailboxes can send.",
        ]}
      />

      <H2 id="spam">Spam filtering</H2>
      <P>
        Incoming mail is scored by the spam filter. Mail that looks like spam is delivered to Junk; mail that scores
        very badly is refused while the sender is still connected, so their server tells them and nothing disappears
        silently. Moving a message into Junk, or out of it, from webmail or any mail app teaches the filter. Virus
        scanning is available when the server was installed with <Mono>--antivirus</Mono>.
      </P>

      <H2 id="automatic-reply">Automatic reply</H2>
      <P>
        Open <strong>Settings</strong>, then <strong>Automatic reply</strong>. Turn on &quot;Send an automatic reply&quot;,
        write the message and save. Everything else is optional:
      </P>
      <List
        items={[
          "First day and last day: replies start and stop on those days, in your own time zone. Leave both empty to reply until you turn it off.",
          "Subject: left empty, replies are titled “Auto:” followed by the subject of the message being answered.",
          "Reply to the same person at most once every 1 to 30 days (7 unless you change it).",
          "Only reply to people I have written to: replies go only to addresses found in your Sent folder. The list is taken again each time you save.",
        ]}
      />
      <P>
        To avoid endless back-and-forth, no reply is sent to mailing lists and newsletters, to other automatic messages
        (including other people&apos;s out-of-office replies), to no-reply and system addresses, to mail that was filed
        into Junk, or to mail that does not name you in To or Cc. Mail sent to an alias that delivers to you is answered
        too, from that alias. Replies are signed for your domain, like mail you send yourself.
      </P>

      <H2 id="filters">Filters</H2>
      <P>
        Open <strong>Settings</strong>, then <strong>Filters</strong>, or press the filter button above a message you are
        reading to start a filter for mail from the same sender. A filter checks each message that arrives and, when it
        matches, does what you chose:
      </P>
      <Table
        head={["A filter can check", "and then"]}
        rows={[
          ["From, To or Cc, Subject, or any other header, for text it contains, is exactly or does not contain", "move the message to a folder (made if it is missing)"],
          ["the size, larger or smaller than a number of megabytes", "mark it as read, or star it"],
          ["whether it has an attachment", "forward it to another address, keeping a copy here or not"],
          ["all of its checks, or any one of them", "delete it straight away, or stop so the filters below are skipped"],
        ]}
      />
      <List
        items={[
          "Filters run from top to bottom, after spam has been moved to Junk. Use the arrows to change the order, and the tick box to pause a filter without deleting it.",
          "Forwarding is only offered when your organisation allows forwarding to other servers. If an administrator turns that off, filters that forward are paused the next time you save your filters; until then the messages they would forward stay in your inbox.",
          "Up to four forward addresses in total across all filters.",
        ]}
      />
      <H3 id="filters-other-apps">Filters from other mail apps</H3>
      <P>
        Webmail keeps its filters and automatic reply in one filter set on the server, called{" "}
        <Mono>rexo-webmail</Mono>. Mail apps that support ManageSieve (port 4190) can keep their own sets. When you save in
        webmail, any set another app had switched on keeps running after webmail&apos;s filters, unchanged. If you change{" "}
        <Mono>rexo-webmail</Mono> itself in another app, webmail says so and keeps a copy called{" "}
        <Mono>rexo-webmail-previous</Mono> before it saves over it.
      </P>
      <P>
        Problems signing in? See <A href="/docs/troubleshooting#mail-sign-in">Troubleshooting</A>.
      </P>
    </DocPage>
  );
}
