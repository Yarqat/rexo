import { A, Callout, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Calendar and contacts: sync with iPhone, Android, Mac and Thunderbird",
  description:
    "Use the Rexo.email calendar and address book in webmail, answer invitations, import contacts from vCard or CSV, and sync with iPhone, iPad, macOS, Android (DAVx5) and Thunderbird over CalDAV and CardDAV.",
  path: "/docs/calendar-contacts",
});

export default function CalendarContacts() {
  return (
    <DocPage
      href="/docs/calendar-contacts"
      title="Calendar and contacts"
      lede="Every mailbox has a calendar and an address book in webmail, stored on your own server and kept in sync with the calendar and contacts apps on your phone and computer."
    >
      <H2 id="overview">Where to find them</H2>
      <P>
        Calendar and Contacts sit next to Mail in webmail. Switch between the three with the area switcher at the top of
        the folder list, or go straight to <Mono>https://mail.example.org/calendar</Mono> and{" "}
        <Mono>https://mail.example.org/contacts</Mono> (with your server&apos;s hostname).
      </P>
      <List
        items={[
          <>The first time you open them, each mailbox gets a calendar called <strong>Calendar</strong> and an address book called <strong>Contacts</strong>. There is nothing to set up.</>,
          "Everything is stored on your own server, next to your mail. Nothing is sent to an outside service.",
          "The same calendar and address book appear in webmail and in every phone or desktop app you connect, so a change made in one place shows up everywhere.",
        ]}
      />

      <H2 id="calendar">Calendar</H2>
      <Table
        head={["Area", "What you can do"]}
        rows={[
          ["Views", "Month, week and day."],
          ["Events", "Create, edit and delete events with a title, place, notes and guests. Mark an event as all day when it has no start and end time."],
          ["Reminders", "Add alerts to an event. They are stored with the event, and your phone and desktop apps show them at the right time. Webmail itself does not pop up alerts."],
          ["Calendars", "Keep several calendars, for example Work and Family, each with its own colour. Create, rename, recolour and delete them."],
          ["Time zones", "Each event has its own time zone, which starts as your browser's. An event set in another time zone shows at the right local time."],
          ["Repeating events", "Repeat daily, weekly on the weekdays you choose, monthly (on the same date, or on a weekday such as the second Tuesday) or yearly. Keep repeating, or end after a number of times or on a date."],
        ]}
      />
      <P>
        Editing a repeating event changes the whole series. Deleting it removes every occurrence. To change just one
        date, end the series before it and create a new event.
      </P>

      <H3 id="invitations">Invitations</H3>
      <P>
        When someone invites you to a meeting by email, the message shows a card with the event and three buttons: <strong>Accept</strong>, <strong>Maybe</strong> and <strong>Decline</strong>.
      </P>
      <List
        items={[
          "Your answer is sent by email from your own address to the person who organised the meeting.",
          "Accept or Maybe puts the event in your calendar. Decline tells the organiser you are not coming and keeps the meeting off your schedule.",
          "When an organiser cancels, the message shows a button to remove the event from your calendar. Deleting an invitation you accepted tells the organiser you are not coming.",
        ]}
      />
      <P>
        You can invite people too. Add their email addresses as guests when you create an event, and each of them gets
        an invitation by email that their own calendar can read. When you change the event they get an update, and when
        you delete it they get a cancellation. When a guest answers, their reply shows who is coming, and one click
        records the answer on your event.
      </P>

      <H2 id="contacts">Contacts</H2>
      <Table
        head={["Area", "What you can do"]}
        rows={[
          ["Browse and search", "All your contacts in one list, with a search box to find someone quickly."],
          ["Edit", "Create, edit and delete contacts, with email addresses, phone numbers, company, job title, address, birthday and notes."],
          ["Groups", "Give contacts group labels, such as Clients or Suppliers. A contact can be in several groups."],
          ["Import", <>Bring contacts in from a vCard file (<Mono key="v">.vcf</Mono>) or a CSV spreadsheet.</>],
          ["Export", "Download every contact as one vCard file or one CSV file, to keep a copy or move them elsewhere."],
          ["Writing mail", "When you type a recipient in a new message, matching contacts from your address book are suggested."],
        ]}
      />

      <H3 id="csv">Importing a CSV file</H3>
      <P>
        Most spreadsheet programs and address books can save contacts as CSV. The first row must hold the column
        names. Rexo recognises these, in any order, and ignores columns it does not know:
      </P>
      <Table
        head={["Column name", "What goes in it"]}
        rows={[
          ["Name", "The full name. Or use First name and Last name instead."],
          ["Email, Email 2, Email 3", <>Email addresses, such as <Mono key="e">hana@example.org</Mono></>],
          ["Phone, Mobile, Work phone", "Phone numbers"],
          ["Organisation (or Company)", "The company or organisation"],
          ["Title", "Job title"],
          ["Street (or Address), City, Region, Postcode, Country", "Postal address"],
          ["Birthday", <>Date of birth, best written as <Mono key="b">1988-04-02</Mono></>],
          ["Notes", "Anything else"],
          ["Groups", "Group labels, separated by semicolons, such as Clients;Newsletter"],
        ]}
      />
      <P>
        If an import does not look right, check that the file&apos;s first row has column names like the ones above,
        then try again. A vCard file needs no preparation.
      </P>

      <H2 id="sync">Sync with your phone and computer</H2>
      <P>
        Phones and desktop apps connect with three details. In webmail, <strong>Settings</strong> has a &quot;Sync with
        your phone&quot; card that shows the exact server address for your mailbox.
      </P>
      <Table
        head={["Setting", "What to enter"]}
        rows={[
          ["Server address", <Mono key="s">https://mail.example.org/dav/</Mono>],
          ["Username", <>Your full email address, such as <Mono key="u">hana@example.org</Mono></>],
          ["Password", "Your mailbox password, the same one you use for webmail"],
        ]}
      />
      <P>
        Use your own server&apos;s hostname in place of <Mono>mail.example.org</Mono>. The steps below are for recent
        versions; menus may be named slightly differently on yours.
      </P>

      <H3 id="iphone">iPhone and iPad</H3>
      <List
        ordered
        items={[
          "Open Settings, then Apps, Calendar, Calendar Accounts, Add Account, Other, Add CalDAV Account.",
          <>Server: <Mono key="s">mail.example.org</Mono>. Enter your full email address and mailbox password, then tap Next and Save.</>,
          "For contacts, open Settings, Apps, Contacts, Contacts Accounts, Add Account, Other, Add CardDAV Account, and enter the same details.",
        ]}
      />
      <P>On older iOS versions these are under Settings, Calendar (or Contacts), Accounts.</P>

      <H3 id="mac">Mac (Calendar and Contacts)</H3>
      <List
        ordered
        items={[
          "Open System Settings, Internet Accounts, Add Other Account, then CalDAV account.",
          <>Set Account Type to Manual. Enter your full email address, your mailbox password, and <Mono key="s">mail.example.org</Mono> as the server address.</>,
          "Repeat with CardDAV account for your contacts.",
        ]}
      />

      <H3 id="android">Android with DAVx5</H3>
      <P>
        Android does not connect to calendar servers by itself, so install the free app DAVx5 from Google Play or
        F-Droid. It brings your calendars and contacts into the phone&apos;s own Calendar and Contacts apps.
      </P>
      <List
        ordered
        items={[
          "Open DAVx5 and add an account. Choose Login with URL and user name.",
          <>Base URL: <Mono key="u">https://mail.example.org/dav/</Mono>. Enter your full email address and mailbox password.</>,
          "Tick the calendars and address books you want on the phone.",
        ]}
      />

      <H3 id="thunderbird">Thunderbird</H3>
      <List
        ordered
        items={[
          <>Calendar: choose New Calendar, then On the Network. Enter your full email address as the username and <Mono key="c">https://mail.example.org/dav/</Mono> as the location. Thunderbird finds your calendars; tick the ones you want.</>,
          <>Contacts: choose New Address Book, then Add CardDAV Address Book, with the same username and <Mono key="a">https://mail.example.org/dav/</Mono> as the location.</>,
          "Enter your mailbox password when asked.",
        ]}
      />

      <H2 id="troubleshooting">If sync does not work</H2>
      <List
        items={[
          <><strong>Wrong password.</strong> Check that the username is the full email address and the password is the one you use in webmail. After several failed sign-ins in a row, new attempts are slowed down; wait a minute before trying again.</>,
          <><strong>The phone says it cannot verify the server.</strong> The server&apos;s certificate is issued automatically once the hostname&apos;s DNS points at it. Until then, apps warn about the temporary certificate. Wait until the certificate is in place rather than accepting the warning.</>,
          <><strong>A suspended mailbox cannot sync.</strong> If someone has switched off sign-in for the mailbox, its apps stop syncing until it is switched back on in the admin panel.</>,
          <><strong>A change does not show up yet.</strong> Apps check for changes on their own schedule. Changes appear at the app&apos;s next sync; on a phone, pull down on the list to refresh.</>,
        ]}
      />

      <H2 id="admins">For administrators</H2>
      <P>
        Nothing extra is needed to turn calendar and contacts on. They work for every mailbox on the server as soon as
        Rexo is installed or updated.
      </P>
      <List
        items={[
          <>The calendar and contacts server runs as the <Mono>radicale</Mono> service in the Rexo Compose project.</>,
          <>Its data lives in the <Mono>rexo_dav</Mono> volume, which is included in <Mono>rexo backup</Mono> and put back by <Mono>rexo restore</Mono>.</>,
          <>Caddy serves the web addresses <Mono>/.well-known/caldav</Mono>, <Mono>/.well-known/carddav</Mono> and <Mono>/dav/</Mono> on your hostname, so apps find the server on their own.</>,
          "No extra DNS records or open ports are needed: everything runs over HTTPS on port 443, like webmail.",
          "Sign-in uses the mailbox's own address and password, so a password reset or a suspended mailbox applies to sync as well.",
        ]}
      />
      <Callout title="See also">
        Setting up mail itself on the same devices is covered in <A href="/docs/webmail">Webmail and mail apps</A>. For
        backups and moving to a new server, see <A href="/docs/backups">Backups and updates</A>.
      </Callout>
    </DocPage>
  );
}
