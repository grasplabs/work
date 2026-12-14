import { personaTopics, topicDepths } from "@grasp-os/shared/interview-lab";
import type {
  PersonaInput,
  PersonaTopic,
} from "@grasp-os/shared/interview-lab";

// The three manners of answering always share a single story and answer key.
interface Scenario extends Omit<PersonaInput, "facts" | "factGuides"> {
  originalDigest: string;
  groups: Record<PersonaTopic, readonly string[]>;
}

const scenarios: readonly Scenario[] = [
  {
    name: "Mara Smit",
    title: "Dispatch coordinator",
    company: "Canal Parcel",
    team: "City routes",
    kind: "own",
    originalDigest:
      "1b079ec45aeba01e58a19449162f220739b4fe2e90afb8212a85eb59a9857fd6",
    background:
      "You’re Mara Smit, getting Canal Parcel’s first deliveries out of the Utrecht depot. Yesterday a late trailer left three drivers waiting in the yard. This morning the first shop on the canal wants its parcels before opening and the trailer still hasn’t docked.",
    groups: {
      responsibilities: [
        "I decide which vans get the first loading bays.",
        "I reserve one cargo bike for addresses inside the pedestrian zone.",
        "I answer drivers’ calls about blocked streets.",
      ],
      workflow: [
        "I group overnight orders by postcode in the route planner.",
        "I put timed deliveries in sequence before I fill the gaps with ordinary stops.",
        "I compare the load volume with the van’s capacity.",
        "I print a bay sheet for each route.",
        "I check the returning vans for parcels still on board.",
      ],
      tools: [
        "I follow the incoming trailer on the fleet map.",
        "I use a magnetic board to pair drivers with van numbers.",
        "I look up road closures on the council’s works map.",
      ],
      handoffs: [
        "The dock lead confirms the pallet count before I release a van.",
        "Drivers send photos of failed deliveries to a shared phone.",
        "I give the afternoon dispatcher a count of cages still waiting by the dock.",
      ],
      exceptions: [
        "I move freight arriving after 06:30 to the afternoon run.",
        "If a cage is missing, I hold just the routes listed on its tag.",
        "I send an oversized bike parcel to the pedestrian zone’s transfer point.",
      ],
      workarounds: [
        "I copy failed stops into tomorrow’s manifest by hand.",
        "I clip matching coloured pegs to both cages when a route spills into a second one.",
        "I draw a loop round the stops a driver can cover on foot from one loading bay.",
      ],
      knowledge: [
        "I allow an extra ten minutes for the goods lift at the shopping centre.",
        "I know which canal houses take deliveries from the street behind them.",
        "I can tell a trailer is still queuing when its dot sits at the weighbridge.",
      ],
      friction: [
        "I lose time matching close-up door photos to stop numbers.",
        "I can’t see a change of bay on sheets that are already in the yard.",
      ],
      improvements: [
        "I’d like drivers to see bay changes on their scanners.",
        "I’d put a stop number on each photo as the driver takes it.",
      ],
    },
  },
  {
    name: "Idris Bell",
    title: "Customer support manager",
    company: "Pebble Ledger",
    team: "Merchant support",
    kind: "lead",
    originalDigest:
      "0134fe4cf20ab429d9ec69d1ed4f3d950273264e1ea3f11c40ead42fec50a49f",
    background:
      "You’re Idris Bell, managing six agents who help independent shops use Pebble Ledger’s invoicing software. A shopkeeper spent most of Friday waiting for your team to sort out a duplicate charge. At the Monday handover everyone wants to know why two agents gave the shop different answers.",
    groups: {
      responsibilities: [
        "I assign one agent to speak to each shop during a billing complaint.",
        "I review cases that have gone a full shift without a reply.",
        "I coach new starters on reading payment histories.",
      ],
      workflow: [
        "The early shift sorts tickets by the next payment deadline.",
        "We ask the shop for the invoice number and both charge dates.",
        "We match each payment attempt to its processor reference.",
        "We tell the shop when to expect the next update.",
        "The closing shift checks for a refund reference before closing a ticket.",
      ],
      tools: [
        "I use Zendesk views to see which shops are waiting on us.",
        "We open the invoice timeline to check when a payment link was used.",
        "We track disputed cases in a separate spreadsheet.",
      ],
      handoffs: [
        "A second agent checks duplicate charges against the processor export.",
        "Only finance can release a refund over €250.",
        "I pass recurring payment link errors to engineering with the attempt IDs.",
      ],
      exceptions: [
        "We pause the refund if the bank has already opened a dispute.",
        "We leave a second authorisation pending if only one charge has settled.",
        "I escalate a refund that shows as failed after finance approved it.",
      ],
      workarounds: [
        "We paste the processor references side by side in a private ticket note.",
        "I set myself a calendar reminder when a shop needs a call after shift change.",
        "We link separate complaints from the shop and its bookkeeper by hand.",
      ],
      knowledge: [
        "I check the currency before comparing two identical amounts.",
        "I look at the settlement batch to explain why Friday’s charge appears on Monday.",
        "We recognise a retried payment by the shared attempt group on the invoice.",
      ],
      friction: [
        "I have to reopen the processor export to see which charge an agent meant by “the second one”.",
        "I can miss a newly opened dispute between spreadsheet updates.",
      ],
      improvements: [
        "I’d make agents select the charge they’re refunding in the ticket.",
        "I’d bring bank dispute alerts straight into the assigned agent’s queue.",
      ],
    },
  },
  {
    name: "Nina Bellamy",
    title: "Booking clerk",
    company: "Elm Quay Theatre",
    team: "Box office",
    kind: "own",
    originalDigest:
      "23a104addb681d290ff13582c8da1a55dc550485dbe07d0a9bc7d7d938e107b5",
    background:
      "You’re Nina Bellamy on the Elm Quay Theatre box office desk, booking school groups into weekday matinees. This morning a teacher rang to add one pupil just as you finished printing the seating plan. The class coach is due before the next box office shift starts.",
    groups: {
      responsibilities: [
        "I set aside seats for school parties.",
        "I quote the school rate for pupils and accompanying adults.",
        "I keep track of which groups need step-free access.",
      ],
      workflow: [
        "I ask which performance fits the school’s return coach time.",
        "I hold a block of seats for five working days after an enquiry.",
        "I space the teachers out along the rows.",
        "I check the purchase order against the agreed ticket price.",
        "I send the school a confirmation showing its row letters.",
      ],
      tools: [
        "I use Spektrix to see which seats are on sale to the public.",
        "I keep the free teacher allowances in a rate sheet by production.",
        "I check coach arrival slots in the foyer diary.",
      ],
      handoffs: [
        "The teacher confirms the final headcount by email.",
        "I ask the house manager to approve changes to wheelchair spaces.",
        "I give the revised plan to the head usher before doors open.",
      ],
      exceptions: [
        "An unsigned purchase order keeps the reservation on hold.",
        "I offer a second performance if the class would have to split across levels.",
        "I check with the teacher before moving a group into restricted-view seats.",
      ],
      workarounds: [
        "I mark late additions on the printed seating plan in pencil.",
        "I use a highlighter to separate neighbouring schools on a shared row.",
        "I bundle tickets in tens so a teacher can count them on the coach.",
      ],
      knowledge: [
        "I leave the aisle end nearest the foyer for the adult meeting latecomers.",
        "I know the balcony stairs bring two classes out at the same narrow landing.",
        "I count the removable chairs in the front row before promising companion seats.",
      ],
      friction: [
        "I can’t tell which usher still has an old printout.",
        "I often get a single total from teachers when I need separate adult and pupil numbers.",
      ],
      improvements: [
        "I’d print the revision time next to the performance date on every plan.",
        "I’d give teachers separate boxes for pupils and adults on the booking form.",
      ],
    },
  },
  {
    name: "Jonas Keller",
    title: "Production planner",
    company: "Birchline Cabinets",
    team: "Workshop planning",
    kind: "own",
    originalDigest:
      "32d178796cc2c2fba4335ffb77f1eabf84e3054af3d77347b5b6a26b2d4df857",
    background:
      "You’re Jonas Keller, planning custom kitchen orders at the small Birchline Cabinets factory. Last week an installer rang from site because the wall was shorter than the drawing showed. The fitters want a return date while the saw is booked solid with other kitchens.",
    groups: {
      responsibilities: [
        "I set the panel saw schedule for each shift.",
        "I reserve sheet stock against confirmed kitchens.",
        "I give installation crews a date for collecting complete orders.",
      ],
      workflow: [
        "I batch cutting jobs by panel finish.",
        "I turn the cabinet drawings into a list of panel sizes.",
        "I nest the pieces on full sheets with the grain running the right way.",
        "I check the edging machine has time for each batch.",
        "I reissue the daily cutting list with a new revision number.",
      ],
      tools: [
        "I read the dimensioned elevations in AutoCAD.",
        "I use CutList Plus to estimate sheet yield.",
        "I track booked saw hours on a whiteboard by the factory door.",
      ],
      handoffs: [
        "The surveyor must sign off dimensions before cutting starts.",
        "The machine operator tells me about breakdowns by phone.",
        "I send the edging crew a marked drawing showing the exposed sides.",
      ],
      exceptions: [
        "A changed measurement puts the entire kitchen order on hold.",
        "I quarantine a sheet with a chipped face until we know which pieces will be visible.",
        "I split a batch across shifts if the saw loses more than an hour.",
      ],
      workarounds: [
        "I check the offcut rack before ordering replacement panels.",
        "I turn the kitchen’s job magnet sideways while we wait for new dimensions.",
        "I keep a cardboard template of the longest end panel for checking awkward remnants.",
      ],
      knowledge: [
        "I allow for the saw kerf between adjacent pieces.",
        "I check the foil batch number because two whites can look different side by side.",
        "I look for a filler strip on the wall end before estimating how much needs recutting.",
      ],
      friction: [
        "I can’t see from the cutting list which pieces are already on the saw bed.",
        "I lose a collection slot if even one matching door misses the finishing run.",
      ],
      improvements: [
        "I’d have the operator scan each sheet as cutting starts.",
        "I’d put the finish batch on every offcut label.",
      ],
    },
  },
  {
    name: "Leila Abbas",
    title: "Housekeeping supervisor",
    company: "Juniper Steps Hotel",
    team: "Rooms",
    kind: "lead",
    originalDigest:
      "4ad86c214f80fa20daa0a20dd90029a658e6fb20ff26f96ea2a239ec4b2933f8",
    background:
      "You’re Leila Abbas, supervising housekeeping for 82 rooms at the Juniper Steps Hotel by the station. Yesterday two guests arrived early while a top-floor guest was still packing after checkout time. Reception called twice while you were taking clean linen upstairs.",
    groups: {
      responsibilities: [
        "I set the room attendants’ workloads for the day.",
        "I arrange cover for breaks on the busiest floors.",
        "I check how many clean twin rooms we have for arriving groups.",
      ],
      workflow: [
        "We assign floors from the morning departure report.",
        "I put confirmed vacant rooms ahead of expected departures.",
        "I count linen packs against the beds we need to change.",
        "I inspect the bathroom and bedding on my round.",
        "We reconcile the paper list with reception at 15:00.",
      ],
      tools: [
        "I use the housekeeping screen in OPERA to see which rooms are occupied.",
        "We carry radios between floors.",
        "I keep the spare key log in the linen cupboard.",
      ],
      handoffs: [
        "Reception flags early arrivals in the booking system.",
        "We photograph damaged furniture for maintenance.",
        "I tell the laundry porter which floor needs the next trolley.",
      ],
      exceptions: [
        "Only a floor supervisor can mark a room ready.",
        "I stop cleaning if we find luggage in a room marked vacant.",
        "I ask reception to take a room out of service if the carpet is soaked.",
      ],
      workarounds: [
        "Late checkouts move to a separate paper list.",
        "I park a spare linen trolley upstairs before the station rush fills the lifts.",
        "We clip a blue peg to a trolley for each cot still to collect.",
      ],
      knowledge: [
        "I budget twice as long for a family room with the sofa bed out.",
        "I check behind the blackout curtains for items guests leave on the sill.",
        "I know the top-floor showers take longest to drain, so I run them first.",
      ],
      friction: [
        "I can’t hear a radio call from inside the service lift.",
        "I’ve had two attendants walk up to the same room after a late departure.",
      ],
      improvements: [
        "I’d give each delayed room a named attendant on reception’s screen.",
        "I’d like a vibration alert when a guest hands in the key to a priority room.",
      ],
    },
  },
  {
    name: "Eva Novak",
    title: "Payroll specialist",
    company: "Copper Kite Studios",
    team: "Payroll",
    kind: "own",
    originalDigest:
      "e0c66e0be692173f02b04d463bf83b13e930b205bd4d37826d604cc7eda874da",
    background:
      "You’re Eva Novak, preparing Friday’s payroll at Copper Kite Studios. A freelance editor joined the permanent staff halfway through the month, and their last invoice covers part of the same week as their first staff timesheet. The controller needs the payment file this afternoon.",
    groups: {
      responsibilities: [
        "I set up new starters on the studio payroll.",
        "I check which earnings belong to each production.",
        "I answer staff queries about their payslips.",
      ],
      workflow: [
        "I import approved hours from the time clock.",
        "I check the first paid day against the contract start date.",
        "I split midmonth transfers across two cost centres.",
        "I run a draft payslip for each new starter.",
        "I compare the draft total against last month’s payment file.",
      ],
      tools: [
        "I use Sage Payroll for the monthly pay run.",
        "I look up project codes in the studio’s production register.",
        "I use an Excel pivot table to total pay by department.",
      ],
      handoffs: [
        "HR sends contract changes through a restricted inbox.",
        "Missing timesheets go back to the shift manager.",
        "The controller signs off the bank export.",
      ],
      exceptions: [
        "I flag any day claimed on both a freelance invoice and a staff timesheet for accounts payable to review.",
        "I leave unapproved overtime out of the run until the manager confirms it.",
        "I rerun the comparison if a correction changes net pay after review.",
      ],
      workarounds: [
        "I keep a list pairing old freelancer numbers with new staff IDs in the payroll folder.",
        "I mark the changeover day on a printed pay calendar to count working days.",
        "I save a separate copy of the draft before trying a backdated adjustment.",
      ],
      knowledge: [
        "I check overnight shifts by their start date because the clock export splits them at midnight.",
        "I look for last month’s one-off bonuses before chasing a drop in total pay.",
        "I use the production wrap date to spot hours charged to a closed job.",
      ],
      friction: [
        "I have to open each contract attachment to find its effective date.",
        "I can spend half an hour tracing a variance when two editors have swapped projects.",
      ],
      improvements: [
        "I’d put the effective date in the subject of every HR change notice.",
        "I’d like the comparison report to show project moves separately from pay rises.",
      ],
    },
  },
  {
    name: "Tomás Vidal",
    title: "Intake supervisor",
    company: "Harbour Thread",
    team: "Clothing returns",
    kind: "lead",
    originalDigest:
      "a500e9bc359e04383790eaf69d1de8ca90b1dbafb91d66d78c8ee9f9a7c436b7",
    background:
      "You’re Tomás Vidal, running the returns desk at Harbour Thread, an online clothing shop. Yesterday a jacket arrived without an order slip. Two shoppers have since asked about refunds for the same style, and the next delivery of returns is already at the door.",
    groups: {
      responsibilities: [
        "I divide incoming sacks between the intake benches.",
        "I decide which garments can go back on sale.",
        "I keep count of returns still waiting for an order match.",
      ],
      workflow: [
        "We scan the parcel label to find the original order.",
        "We compare the size sewn into the garment with the order line.",
        "We check pockets before the garment goes on a hanger.",
        "We inspect cuffs and seams under the bench lamp.",
        "We record a reason for each returned item.",
      ],
      tools: [
        "Our handheld scanners read the carrier barcodes.",
        "I use Shopify to pull up the original basket.",
        "We print fresh stock tags on a Zebra printer.",
      ],
      handoffs: [
        "Customer service asks the sender for proof of purchase.",
        "We send damaged garments to the repair bench on Thursdays.",
        "The stockroom confirms the shelf location before we reopen online sales.",
      ],
      exceptions: [
        "Unidentified parcels go into a numbered bin.",
        "A missing care label rules out resale.",
        "We hold a two-piece set if only one piece comes back.",
      ],
      workarounds: [
        "I write the bin number on the empty mailer so we can find the tracking label later.",
        "We thread a ribbon through matching belt loops to keep loose belts with their coats.",
        "I photograph faded style codes under side lighting so I can enlarge the digits.",
      ],
      knowledge: [
        "I check the lining colour to tell last winter’s jacket from this year’s version.",
        "I look inside the side seam for the factory code on reversible garments.",
        "I recognise our exchange parcels by the extra label under the return sticker.",
      ],
      friction: [
        "I can’t match a self-posted parcel if the shopper leaves the tracking field blank and there’s no slip.",
        "We lose bench space to bulky coats waiting for Thursday.",
      ],
      improvements: [
        "I’d let shoppers add their own tracking number after posting a return.",
        "I’d give repairs a rolling rail we could wheel off the intake floor each evening.",
      ],
    },
  },
  {
    name: "Amina Bakri",
    title: "Rights coordinator",
    company: "Blue Stair Press",
    team: "Foreign editions",
    kind: "own",
    originalDigest:
      "af6e37c2ea35dbf764fd545122c9111b4e44c186a6ebae15d8928592b3baba3d",
    background:
      "You’re Amina Bakri, licensing illustrated books to overseas publishers for Blue Stair Press. A publisher has asked for a translation that includes a museum’s artwork. They want a quote before their acquisitions meeting, and the picture credits take up three pages.",
    groups: {
      responsibilities: [
        "I negotiate the languages and markets covered by each licence.",
        "I keep a record of what we can supply for each edition.",
        "I chase publishers for sales statements on licensed titles.",
      ],
      workflow: [
        "I log enquiries by language and territory.",
        "I check existing exclusivity in the rights register.",
        "I compare the requested formats with the author’s grant of rights.",
        "I price the offer against the proposed first print run.",
        "I enter the renewal date in a shared calendar.",
      ],
      tools: [
        "I use FileMaker to look up signed deals by title.",
        "I search the picture desk’s credit sheet by figure number.",
        "I mark the pages under discussion in Acrobat.",
      ],
      handoffs: [
        "The editor supplies a sample chapter for the licensee.",
        "I ask the picture editor for copies of the original image licences.",
        "I send agreed advance terms to accounts for invoicing.",
      ],
      exceptions: [
        "Museum images need separate permission from the collection owner.",
        "I exclude uncleared illustrations from the offer.",
        "I refer overlapping territory requests to our rights director before quoting.",
      ],
      workarounds: [
        "I make a contact sheet of cropped images when the captions have changed between editions.",
        "I send a low-resolution layout with grey boxes where pictures are missing.",
        "I keep a table matching old plate numbers to the new page proofs.",
      ],
      knowledge: [
        "I check the credit line for a separate photographer even when the museum owns the work.",
        "I read the reversion clause before treating a quiet territory as available.",
        "I check the back cover separately because a cover use can cost more than an inside page.",
      ],
      friction: [
        "I lose time chasing permissions filed under the book’s working title.",
        "I often get a print quantity without a breakdown by country.",
      ],
      improvements: [
        "I’d index permission letters by ISBN as well as title.",
        "I’d ask publishers to list the planned print run for each territory on the enquiry form.",
      ],
    },
  },
  {
    name: "Sander Maas",
    title: "Fleet mechanic",
    company: "Polder Pedals",
    team: "Bike maintenance",
    kind: "own",
    originalDigest:
      "749c468364e730498e87e3b5f4709dfb10af4cdab35cbb9806feb8dbf78d82d7",
    background:
      "You’re Sander Maas, keeping Polder Pedals rental bikes running across four stations. A commuter has reported that the chain is skipping again on a bike you serviced recently. You’ve got one circuit of the stations before the evening rush.",
    groups: {
      responsibilities: [
        "I decide which bikes I can fix at the station.",
        "I keep the service van stocked with common spares.",
        "I take unsafe bikes out of circulation.",
      ],
      workflow: [
        "I sort repair jobs by station vacancy.",
        "I scan the frame code to read earlier repairs.",
        "I check the reported fault on the stand.",
        "I take the bike round the yard under load after the repair.",
        "I record replaced components on a paper job card.",
      ],
      tools: [
        "I use the fleet app to count rentable bikes at each station.",
        "I carry a chain wear gauge in my saddlebag.",
        "I use a spoke key for minor wheel corrections.",
      ],
      handoffs: [
        "The warehouse sends parts on the noon shuttle.",
        "I give the collection driver a list of frame numbers to pick up.",
        "The dispatcher puts the bike back on the rental map.",
      ],
      exceptions: [
        "Repeat faults go to the central workshop.",
        "I set aside bikes with unreadable frame codes for identification.",
        "I stop a road test if the steering binds when I turn the bars.",
      ],
      workarounds: [
        "I secure the bike in the van if I can’t confirm a lockout at the station.",
        "I tape the worn part to the workshop card so the next mechanic can see the wear pattern.",
        "I sketch the position of a noise on a wheel diagram when I can’t reproduce it twice.",
      ],
      knowledge: [
        "I can feel a stiff chain link as a regular kick through the pedals.",
        "I check for a loose mudguard stay when a rider describes a rattle over paving stones.",
        "I look for a shiny rub mark inside the chain case before blaming the gears.",
      ],
      friction: [
        "I sometimes reach an empty dock because a recovery van has already collected the bike.",
        "I can’t read yesterday’s paper card while it’s still in another van.",
      ],
      improvements: [
        "I’d like a pickup scan to clear the job from my station list.",
        "I’d attach a photo of each completed card to the frame history.",
      ],
    },
  },
  {
    name: "Ruth Mensah",
    title: "Admissions lead",
    company: "Orchard Evening College",
    team: "Adult learning",
    kind: "lead",
    originalDigest:
      "c9bcad17b171962b42f922b1cbc959099ac6e2105581cb894b243c37027bfbaa",
    background:
      "You’re Ruth Mensah, leading admissions for part-time courses at Orchard Evening College. This term two evening classes filled before the employer sponsorship letters arrived. Applicants on the waiting lists are ringing to find out whether to change their shifts.",
    groups: {
      responsibilities: [
        "I set the intake limit with each course leader.",
        "I oversee the queue for evening classes with more applicants than seats.",
        "I handle questions from employers paying course fees.",
      ],
      workflow: [
        "We timestamp applications when the online form arrives.",
        "We check the entry requirements for the applicant’s chosen level.",
        "We send eligible applicants an offer with the first class date.",
        "We check the employer’s letter against the course fee.",
        "We fill vacancies in application order among eligible people on the waiting list.",
      ],
      tools: [
        "I use the admissions portal to see which offers are outstanding.",
        "We keep employer letters in a restricted SharePoint folder.",
        "I check room capacities in the college timetable.",
      ],
      handoffs: [
        "Tutors assess applicants without the usual certificates.",
        "We send the employer’s billing address and purchase order to finance.",
        "The registrar imports the final roster from a CSV file.",
      ],
      exceptions: [
        "We hold sponsored places until the employer letter arrives.",
        "We release unpaid places ten days before the first class.",
        "Waitlist offers expire after two working days.",
      ],
      workarounds: [
        "I pencil likely vacancies on a desk copy of the class list before the payment deadline.",
        "We keep a call sheet for applicants who can only answer during a shift break.",
        "I add the course code to the filename when an employer sends several letters titled “Training”.",
      ],
      knowledge: [
        "I check for letters in the evening inbox before releasing unconfirmed sponsored holds at the ten-day cutoff.",
        "I treat a letter covering only tuition as leaving the materials fee outstanding.",
        "I check the college closure calendar before dating a Friday waitlist offer.",
      ],
      friction: [
        "I can’t tell from an employer’s trading name which account finance has used.",
        "We get calls about full classes while the website still shows yesterday’s vacancies.",
      ],
      improvements: [
        "I’d include the employer account number on sponsorship requests.",
        "I’d update the public seat count whenever we place or release a hold.",
      ],
    },
  },
  {
    name: "Malik Durand",
    title: "Facilities scheduler",
    company: "Slate Yard Offices",
    team: "Building services",
    kind: "own",
    originalDigest:
      "54566319842a4e32b3c9ebf12716b4c4bf0850cd44f45514203ab7f136f4ae24",
    background:
      "You schedule repairs across three serviced offices for Slate Yard Offices. Last night a contractor got as far as the locked plant room and went home. The tenant wants a return time before you’ve even had a chance to speak to the morning caretaker.",
    groups: {
      responsibilities: [
        "I fit planned maintenance around tenant move-in dates.",
        "I decide which trade to book from the fault description.",
        "I track call-out charges for visits where nobody got in.",
      ],
      workflow: [
        "I group requests by building in the ticket queue.",
        "I check for an open job on the same asset before raising another.",
        "I agree a two-hour arrival window with the contractor.",
        "I put the visit time on the ticket once the booking comes through.",
        "I attach the tenant’s confirmation before closing the job.",
      ],
      tools: [
        "I look up equipment numbers in the TOPdesk asset register.",
        "I reschedule missed visits in the contractor portal.",
        "I keep the duty rota open in Outlook while I book evenings.",
      ],
      handoffs: [
        "Reception confirms when a tenant can grant access.",
        "I give the caretaker a list of keys to collect for the next shift.",
        "I ask the engineer for a service sheet before I contact the tenant.",
      ],
      exceptions: [
        "Out-of-hours visits need a named escort.",
        "I ring the duty engineer straight away for a leak spreading between floors.",
        "I leave the job open for parts if the engineer only made a temporary repair.",
      ],
      workarounds: [
        "I put our ticket number in the contractor’s directions box so it prints on the job sheet.",
        "I pencil in a second slot when two trades need the same riser in sequence.",
        "I ask reception for a photo of the door plate when a tenant uses an old room name.",
      ],
      knowledge: [
        "I know the west building’s plant keys stay with the caretaker overnight.",
        "I allow twenty minutes for the goods lift during the morning delivery round.",
        "I check which floor is affected when someone says the whole building is cold.",
      ],
      friction: [
        "The portal does not update our ticket queue.",
        "I often get a missed visit invoice before the engineer’s notes arrive.",
      ],
      improvements: [
        "I’d like the booking form to ask who holds the key for that room.",
        "I want a daily list of visits where the contractor and our diary show different times.",
      ],
    },
  },
  {
    name: "Inès Laurent",
    title: "Exhibitions producer",
    company: "Tidal Glass Museum",
    team: "Temporary shows",
    kind: "own",
    originalDigest:
      "994c22187fc3e489340c4e1cad1805c2f45999446364c065a9b9026986496b87",
    background:
      "You produce travelling shows at Tidal Glass Museum. A lender has just sent a side view of an incoming sculpture, and it’s too tall for the vehicle you booked. You’ve got one morning on the loading bay before the exhibition builders take it over.",
    groups: {
      responsibilities: [
        "I plan the order in which loans come into the galleries.",
        "I keep freight costs within the exhibition budget.",
        "I arrange cover for each object from collection through to its return.",
      ],
      workflow: [
        "I record crate dimensions in the loan register.",
        "I check the packed height against the rear door opening.",
        "I walk the route from the bay to the plinth with the art handlers.",
        "I book the lift for the unloading crew.",
        "I keep the signed receipt with the loan agreement.",
      ],
      tools: [
        "I use Airtable to track which loan agreements are still unsigned.",
        "I measure tight turns on a scale floor plan in Acrobat.",
        "I keep the latest packing photographs in a SharePoint folder for each loan.",
      ],
      handoffs: [
        "The lender approves the transport company.",
        "I give the installation lead a numbered unloading sequence.",
        "The registrar checks the condition report on arrival.",
      ],
      exceptions: [
        "Oversized crates need a separate loading slot.",
        "I ask the courier for a revised quote after a vehicle change.",
        "I pause unpacking if a shock indicator has tripped until the registrar gives the go-ahead.",
      ],
      workarounds: [
        "I tape out the crate footprint on the floor to try a tight corner.",
        "I ask for a photo with a tape measure when the packing drawing leaves out the skids.",
        "I swap the order of two gallery installs to keep the handlers working through a freight delay.",
      ],
      knowledge: [
        "I check whether the lender allows the piece to travel on its side.",
        "I check that the whole crate base will fit on the tail lift.",
        "I leave space at the lid end for the handlers to pull the long bolts out.",
      ],
      friction: [
        "I sometimes get the object measurements weeks before I get the packed size.",
        "I lose the provisional vehicle booking if the lender takes more than two days to reply.",
      ],
      improvements: [
        "I’d like a drawing of the usable door opening with every vehicle quote.",
        "I want the bay diary to show when the empty crates are coming back out.",
      ],
    },
  },
  {
    name: "Pieter Vos",
    title: "Packing shift lead",
    company: "Green Span Growers",
    team: "Flower exports",
    kind: "lead",
    originalDigest:
      "a838552a7ee5086e8146e2027b5adc48584c56fb3caf7cb78a7f3462f9d737dd",
    background:
      "You run the evening packing shift at Green Span Growers, a cut flower cooperative. A buyer changed the bunch size just as the first trolleys were heading for dispatch. The lorry is due in half an hour and some of the order is already sleeved.",
    groups: {
      responsibilities: [
        "I set a stem target for each bench at the start of the shift.",
        "I choose which export orders get packed first.",
        "I sign off the last trolley before it leaves the cold room.",
      ],
      workflow: [
        "We print packing lists after the afternoon auction.",
        "We work out whole bunches from the confirmed stem count.",
        "We separate short stems for local orders.",
        "We check the first bunch from each bench against the buyer’s spec.",
        "We count buckets onto the trolley before wrapping it.",
      ],
      tools: [
        "We use the auction export in Excel to sort lots by buyer.",
        "I set the label printer to the buyer’s pack code.",
        "We scan a sleeve at the bench to see what the warehouse scanner will read.",
      ],
      handoffs: [
        "Growers confirm available stems by phone.",
        "I give dispatch the final trolley count by destination.",
        "The carrier signs for each trolley at collection.",
      ],
      exceptions: [
        "A changed bunch size requires fresh barcode labels.",
        "I stop the bench if two varieties turn up under one lot number.",
        "We set aside any part bunch until sales agrees what to do with the balance.",
      ],
      workarounds: [
        "We borrow packers from the grading line during peaks.",
        "We put a coloured peg on the last bucket packed before a spec change.",
        "I split a rush order across two benches and give each a separate bucket tally.",
      ],
      knowledge: [
        "I measure from the cut end to the base of the flower head for our rose orders.",
        "I allow an extra shelf gap for lilies with open buds.",
        "I can tell a sleeve is too tight when the outer stems bow as it slides on.",
      ],
      friction: [
        "I have to unwrap a full trolley to reach the labels on the middle buckets.",
        "We lose track of loose stems when a grower phones in a smaller count halfway through packing.",
      ],
      improvements: [
        "I’d like the bench display to show how many bunches the remaining stems will make.",
        "I want old pack codes to trigger a warning at the dispatch scanner.",
      ],
    },
  },
  {
    name: "Clara Jensen",
    title: "Account coordinator",
    company: "North Fern Media",
    team: "Radio campaigns",
    kind: "own",
    originalDigest:
      "9802f107a7e7eb5543baa3d77a6f71fed64ff1a40339d763c9f39983d35663e1",
    background:
      "You book local radio airtime for retail clients at North Fern Media. A shop changed the offer in its script after the station locked tomorrow’s schedule. The old recording is still down for the breakfast show and the shop opens at nine.",
    groups: {
      responsibilities: [
        "I look after each retailer’s airtime spend across stations.",
        "I keep track of which offer can run on which dates.",
        "I check the station invoice before it goes to accounts.",
      ],
      workflow: [
        "I reserve spots against the client’s weekly budget.",
        "I match the recorded duration to the length of the slot.",
        "I give each approved version a separate copy code.",
        "I check the station’s running order for the right code.",
        "I compare broadcast logs with booked slots.",
      ],
      tools: [
        "I send audio files through the station portal.",
        "I use an Excel grid to count spots by time band.",
        "I check the first and last seconds of each file in Audition.",
      ],
      handoffs: [
        "The client approves the final recording by email.",
        "Late changes go directly to the duty producer.",
        "I send the studio a pronunciation guide for local place names.",
      ],
      exceptions: [
        "I request replacement airtime for missed spots.",
        "I ask the station to pull a spot if the offer expires before the next available slot.",
        "I get a new price agreed before moving a daytime spot into breakfast.",
      ],
      workarounds: [
        "I read the revised copy aloud against a stopwatch before booking another studio session.",
        "I put the shop name first in the filename because the portal cuts off the end.",
        "I keep an approved brand spot on standby for gaps between promotions.",
      ],
      knowledge: [
        "I check the station’s own breakfast hours because one ends the band at nine and another at ten.",
        "I use the actual play time to settle disputes about spots near the hour.",
        "I leave the last two seconds free for the station’s local tag on shared campaigns.",
      ],
      friction: [
        "I get logs with the agency code where I expect the retailer’s name.",
        "I can’t see whether the presenter has picked up a late change from the upload receipt.",
      ],
      improvements: [
        "I’d like a listen button beside each slot on the final running order.",
        "I want replacement spots to carry the original booking number through to the invoice.",
      ],
    },
  },
  {
    name: "Daan de Wit",
    title: "Volunteer coordinator",
    company: "Bridge Basket Trust",
    team: "Community meals",
    kind: "own",
    originalDigest:
      "6eccf5324a720c97e59cdc48d8d4cbd4819a8bc75b6db0ff84243f9cdbb96bf7",
    background:
      "You coordinate volunteers for the weekly meal service at Bridge Basket Trust. Three volunteers cancelled on the morning of the last session and the first delivery was already at the door. You had to work out who could start in the kitchen while you found cover for the hall.",
    groups: {
      responsibilities: [
        "I make sure we have people for setup, service and washing up.",
        "I pair new volunteers with a regular for their first session.",
        "I keep a tally of volunteer hours for the trust.",
      ],
      workflow: [
        "I collect availability through a monthly form.",
        "I put the kitchen lead on the rota first.",
        "I match volunteers to shifts in a shared calendar.",
        "I send out arrival times on Thursday evening.",
        "I enter actual attendance from a paper sign-in sheet.",
      ],
      tools: [
        "I use Google Forms to ask which jobs people are happy to do.",
        "I keep the standby phone list in a restricted Google Sheet.",
        "I print task cards for the tables by the kitchen door.",
      ],
      handoffs: [
        "The venue manager confirms the room capacity.",
        "I give the kitchen lead the names of the prep team the night before.",
        "I tell the welcome desk how many tables we can staff before they open the doors.",
      ],
      exceptions: [
        "I call the standby list for same-day cancellations.",
        "I check with the venue before adding a second sitting.",
        "I ask late arrivals to report to me before joining a table team.",
      ],
      workarounds: [
        "I move a regular from setup to prep when we’re short in the kitchen.",
        "I offer the wash-up hour on its own to people who can’t make a whole shift.",
        "I put spare aprons on empty stations so I can see the gaps from the door.",
      ],
      knowledge: [
        "Each shift needs an experienced kitchen lead.",
        "I count a driver as available for hall work only after the last collection.",
        "I allow two people for the folding tables because they have to come down a narrow stair.",
      ],
      friction: [
        "I sometimes get a yes to the calendar invite for the whole month when someone means one week.",
        "I spend Sunday matching first names on the sheet to people with the same name on the rota.",
      ],
      improvements: [
        "I’d like volunteers to confirm each date separately from their phones.",
        "I want a sign-in sheet printed from that week’s rota with space for finish times.",
      ],
    },
  },
  {
    name: "Lina Costa",
    title: "Survey operations lead",
    company: "River Arc Mapping",
    team: "Field surveys",
    kind: "lead",
    originalDigest:
      "58ae6db98815f05aa5b1f6e8de69a53e5d9a7b24e4802597ed2a0c2af9afbc40",
    background:
      "You lead the River Arc Mapping crews updating municipal street maps. Roadworks cut off yesterday’s planned survey halfway down a street. The council is expecting the zone by Friday and the crew has already moved on to the next district.",
    groups: {
      responsibilities: [
        "I set the weekly coverage target with the council.",
        "I decide which crew takes each district.",
        "I sign off the street map changes we deliver.",
      ],
      workflow: [
        "We divide streets into daily survey zones.",
        "We overlay the closure list on the planned routes.",
        "We download a map pack for each crew before they leave.",
        "We mark the last surveyed junction at the end of a run.",
        "We reconcile completed street lengths against the plan each evening.",
      ],
      tools: [
        "We draw zone boundaries in QGIS.",
        "Crews save observations offline in tunnels.",
        "I use the QField sync log to see which devices still have edits waiting.",
      ],
      handoffs: [
        "The municipality supplies the latest closure list.",
        "A data technician checks uploads for missing coordinates.",
        "We return incomplete zones to the original crew.",
      ],
      exceptions: [
        "We move inaccessible streets to a revisit queue.",
        "I send a second pair to check a street name when the signs at either end disagree.",
        "We flag a new footpath for council review if it falls outside the supplied boundary.",
      ],
      workarounds: [
        "We start from the opposite end of a closed street to cover the open stretch.",
        "We sketch the junction on the field sheet when the basemap still shows a roundabout.",
        "I give the crew a nearby reserve block to survey during a short closure.",
      ],
      knowledge: [
        "I use the corner building numbers to tell two parallel service roads apart.",
        "We check both sides of a divided road for different access signs.",
        "I look for a sudden sideways jump in the track beside tall buildings before accepting a new bend.",
      ],
      friction: [
        "I get closure lists by street name even when only one block is shut.",
        "We lose time matching photos to junctions when a camera clock drifts.",
      ],
      improvements: [
        "I’d like the council to send the start and end junctions for each closure.",
        "I want the map to highlight gaps between adjoining crews’ tracks before they leave the area.",
      ],
    },
  },
  {
    name: "Owen Price",
    title: "Post-production editor",
    company: "Hearthlight Audio",
    team: "Podcasts",
    kind: "own",
    originalDigest:
      "5a0af56e8c8c98619f4296f8149b31d956a98d5ef08c3bd1f00a73eb810b8767",
    background:
      "You edit Hearthlight Audio’s weekly interview programme. Last week a guest asked to take back a comment after hearing the first cut. The host refers to it again in the closing minute, and the episode is due in the feed at breakfast.",
    groups: {
      responsibilities: [
        "I turn the full interview into a half-hour episode.",
        "I balance the voices against the theme music.",
        "I deliver the release master and a clean archive mix.",
      ],
      workflow: [
        "I sync the guest track against the studio recording.",
        "I listen through once to mark the sections that carry the story.",
        "I mark uncertain names in a transcript.",
        "I update chapter markers after every cut.",
        "I play back the encoded episode on headphones before delivery.",
      ],
      tools: [
        "I cut the dialogue in Reaper with the tracks grouped.",
        "I use RX to take isolated clicks out of speech.",
        "I keep a loudness meter on the master bus.",
      ],
      handoffs: [
        "The producer confirms spellings with the guest.",
        "I send the producer a timecoded list of any pickups we need.",
        "The host approves the private listening link before release.",
      ],
      exceptions: [
        "A retraction requires a fresh transcript export.",
        "I ask the host to record a new link if a cut leaves a question hanging.",
        "I go back to the local backup when the guest’s call drops out.",
      ],
      workarounds: [
        "I patch a gap with room tone from the same microphone.",
        "I line up a shared laugh if the opening clap is missing.",
        "I search the closing summary for references to anything we’ve taken out.",
      ],
      knowledge: [
        "I cut on the intake of breath to keep the start of the next word intact.",
        "I check the sync near the end because separate recorders can drift over half an hour.",
        "I listen in mono for a hollow sound where the guest bleeds into the studio track.",
      ],
      friction: [
        "I get notes against the old listening link after I’ve already moved the edit points.",
        "I can spend longer unpicking two people talking over each other than cutting a whole answer.",
      ],
      improvements: [
        "I’d like review comments to carry the cut number automatically.",
        "I want the transcript export to pick up our list of verified names.",
      ],
    },
  },
  {
    name: "Yara Haddad",
    title: "Procurement officer",
    company: "Dune Loom Interiors",
    team: "Fabric sourcing",
    kind: "own",
    originalDigest:
      "5c7de816fbd733aedfb76d777304d32e18e1f8c1c92ad2b34a8412311b680330",
    background:
      "You buy upholstery fabric for commercial projects at Dune Loom Interiors. Two rolls for a hotel arrived in different shades and the workshop has laid them out side by side. The upholsterer needs to know which chairs can go ahead before the cutting table frees up.",
    groups: {
      responsibilities: [
        "I buy the metreage on the upholsterer’s cutting list.",
        "I track what we’ve committed against each project’s fabric allowance.",
        "I book deliveries around the workshop’s cutting dates.",
      ],
      workflow: [
        "I consolidate fabric orders by mill.",
        "I check usable width against the widest panel on the cutting plan.",
        "I request a single dye lot for each room.",
        "I get a roll allocation in writing before releasing the order.",
        "I match the delivery note to the purchase order.",
      ],
      tools: [
        "I raise purchase orders in Business Central.",
        "I use an Excel room schedule to total metres by colourway.",
        "I keep the mill’s shade cards in a binder by collection.",
      ],
      handoffs: [
        "Designers approve a physical swatch.",
        "I give receiving the expected roll numbers before the lorry arrives.",
        "I send the workshop a release list showing which rolls belong to each room.",
      ],
      exceptions: [
        "Mixed lots go on hold at receiving.",
        "I ask the mill for replacement dates before changing the schedule.",
        "I query any roll shorter than the longest continuous cut on its allocation.",
      ],
      workarounds: [
        "I ask the mill to reserve the balance of a lot while we wait for final measurements.",
        "I lay samples edge to edge by the window when the warehouse lighting masks a difference.",
        "I ask the cutter to try the small panels in the offcuts before I order another roll.",
      ],
      knowledge: [
        "I allow an extra pattern repeat for matching across adjoining cushions.",
        "I check that both pieces of velvet have the pile running the same way before judging shade.",
        "I read the batch off the roll end because a colour code can cover several dye runs.",
      ],
      friction: [
        "I often get a stock figure that combines remnants from several lots.",
        "I have to chase credit notes when the mill collects a return under its own reference.",
      ],
      improvements: [
        "I’d like the mill’s availability sheet to show continuous lengths by lot.",
        "I want the receiving team to attach a roll-end photo to each delivery line.",
      ],
    },
  },
  {
    name: "Noah Berg",
    title: "Claims team lead",
    company: "Linden Wheel Cover",
    team: "Bicycle claims",
    kind: "lead",
    originalDigest:
      "fb4d835cf420740497369293d56d70f63a1a83cb50087968bfc2a08ca8b890b7",
    background:
      "You lead the bicycle damage claims team at Linden Wheel Cover. A customer sent two estimates for the same repair, and both are sitting in the morning queue. Your team needs to work out why the totals differ before anyone promises a settlement.",
    groups: {
      responsibilities: [
        "I balance the open claims between handlers.",
        "I coach new handlers on writing settlement letters.",
        "I check a sample of closed cases every Friday.",
      ],
      workflow: [
        "We assign cases by policy language.",
        "We check the date of the incident against the policy period.",
        "We flag duplicate estimates using the frame number.",
        "We deduct the applicable excess from the approved repair cost.",
        "We log the settlement reference in the claim record.",
      ],
      tools: [
        "I use the claims dashboard to find files with no recent activity.",
        "We keep the original estimates as separate attachments in the case file.",
        "I use an Excel comparison sheet for parts and labour.",
      ],
      handoffs: [
        "An assessor compares the estimate with damage photos.",
        "We ask the repair shop to explain price differences.",
        "We send the agreed settlement amount to finance with the claim number.",
      ],
      exceptions: [
        "A supervisor reviews cases above €1500.",
        "I refer a case back to the assessor if the shop adds damage after stripping the bike.",
        "We ask for a clearer photo when the frame number is partly hidden.",
      ],
      workarounds: [
        "We line up parts by manufacturer code when shops use different descriptions.",
        "I put the estimate date in the attachment title when both files arrive as quote.pdf.",
        "We link repeat submissions to the first case so the customer gets one reply.",
      ],
      knowledge: [
        "I check whether the shop has included VAT before comparing totals.",
        "I check whether the shop has charged twice for fitting a tyre during a wheel change.",
        "I compare incident dates because the same bike can come back with unrelated damage.",
      ],
      friction: [
        "We get revised quotes with the old estimate number and no indication of what changed.",
        "I have to open each case to see whether we’re waiting on the shop or the customer.",
      ],
      improvements: [
        "I’d like a side-by-side view that highlights changed quantities on revised quotes.",
        "I want a separate queue for settlements returned by finance.",
      ],
    },
  },
  {
    name: "Sofia Vermeer",
    title: "Scheduling assistant",
    company: "Oak Lane Dental",
    team: "Appointments",
    kind: "own",
    originalDigest:
      "caee4fa686906502a1b01104115bd53c869ac655971b7461f79c53b8107a28ee",
    background:
      "You manage appointments for both Oak Lane Dental practices. A broken chair took a whole afternoon out of one diary just as the first patients were setting off. You have the morning to find new times while the usual booking calls keep coming in.",
    groups: {
      responsibilities: [
        "I book longer treatment visits around the dentists’ fixed clinic sessions.",
        "I keep a short-notice list for patients who want an earlier slot.",
        "I reserve time for urgent appointments each morning.",
      ],
      workflow: [
        "I check chair availability in each practice calendar.",
        "I block the unusable chair for the confirmed repair window.",
        "I call affected patients in appointment order.",
        "I check the new slot against the original appointment length.",
        "I send a new confirmation after moving a booking.",
      ],
      tools: [
        "I use the colour key in Dentally to tell visit types apart.",
        "I check the shared Outlook rota for nurse cover.",
        "I look at the SMS delivery report when a patient says a reminder never arrived.",
      ],
      handoffs: [
        "The practice manager confirms equipment downtime.",
        "I give reception a list of patients who may still turn up at the old site.",
        "I ask the dentist which follow-ups have to stay in the same week.",
      ],
      exceptions: [
        "I offer the other location only with the patient’s agreement.",
        "Unanswered calls go on the evening callback list.",
        "I check with the lab before bringing a fitting forward.",
      ],
      workarounds: [
        "I hold a slot under a temporary diary block while I’m on the phone.",
        "I search for two adjoining gaps when a family wants to come together.",
        "I work backwards from the last bus when someone can only get to the branch by public transport.",
      ],
      knowledge: [
        "I allow ten minutes between sites for the dentist who covers both practices on Fridays.",
        "I know which rooms have the scanner needed for a digital impression.",
        "I check the linked hygiene visit before moving a check-up booked for the same day.",
      ],
      friction: [
        "I can’t see both practices side by side on the reception screen.",
        "I sometimes get a reply to the old reminder after the patient has agreed to move.",
      ],
      improvements: [
        "I’d like a single view of free chairs filtered by equipment.",
        "I want the callback list to clear when a colleague rebooks someone at the other desk.",
      ],
    },
  },
  {
    name: "Emil Richter",
    title: "Warehouse manager",
    company: "Beacon Stage Hire",
    team: "Equipment rental",
    kind: "lead",
    originalDigest:
      "bb5dc4e09d8ebed044b261726c71fc830b240f882fba57dfc55d479b8360c713",
    background:
      "You run the lighting warehouse at Beacon Stage Hire, where touring crews collect their rigs by the lorry load. Several cases came back from a festival a day late. The next tour loads out at noon and its floor lights are still on the returns bench.",
    groups: {
      responsibilities: [
        "I decide which tour gets the first pick of the prep bays.",
        "I keep track of the spare fixtures travelling with each rig.",
        "I arrange cover for overnight returns on festival weekends.",
      ],
      workflow: [
        "We reserve equipment by serial number.",
        "I pull the fixtures in the order they appear on the lighting plan.",
        "We scan each light into its flight case as we pack.",
        "I check the case count before the lorry doors close.",
        "We reconcile missing cables against the outbound checklist.",
      ],
      tools: [
        "I use Rentman to see when each fixture is due back.",
        "We use handheld scanners to read the asset labels.",
        "I mark the collection times on a whiteboard by the loading door.",
      ],
      handoffs: [
        "The workshop signs off returned units before reuse.",
        "The event producer approves substitution costs.",
        "I give the tour technician a list of the addresses programmed into the lights.",
      ],
      exceptions: [
        "I quarantine any case that comes back with water inside.",
        "We count a sealed case as unverified until we lift the lid.",
        "I hold back a pair of moving heads if their firmware versions differ.",
      ],
      workarounds: [
        "We split incomplete kits onto a separate shelf.",
        "We hire substitutes from a partner for overlapping bookings.",
        "I use the serial plate to trace a fixture with a torn barcode.",
      ],
      knowledge: [
        "I can tell which foam insert fits by the shape of the yoke.",
        "I check the connector ends because two cable types share the same red tape.",
        "I allow an extra hour for a rig that needs its clamps changed.",
      ],
      friction: [
        "We lose time hunting for accessories when crews swap case lids.",
        "I can’t see the workshop queue from the booking screen.",
      ],
      improvements: [
        "I’d like a warning when a return leaves less than four hours for prep.",
        "I’d put a photo of the packed tray inside each lid.",
      ],
    },
  },
  {
    name: "Mei Tan",
    title: "Implementation consultant",
    company: "Amber Desk Software",
    team: "Customer onboarding",
    kind: "own",
    originalDigest:
      "7cfefbdaedc643a6dde93ebbcc00d10fa63127b8c6087e63f98074d86ec0a646",
    background:
      "You help small firms move their project records into Amber Desk Software. Two projects in the latest export share a customer code, and the office manager has already set aside Friday afternoon for the move. You need to find out which records belong together before the team stops entering work in the old system.",
    groups: {
      responsibilities: [
        "I agree how many years of closed projects to bring across.",
        "I find out who can answer questions about the old database.",
        "I walk the customer through finding their projects after the move.",
      ],
      workflow: [
        "I ask the customer for a sample export.",
        "I map source columns in a workbook.",
        "I load the customer records before the projects that refer to them.",
        "I compare staging totals with the source export.",
        "I rerun the import with a fresh export at cutover.",
      ],
      tools: [
        "I use Power Query to strip spaces from the ends of codes.",
        "I use Excel filters to find blank project IDs.",
        "I use the import log to locate rejected rows by line number.",
      ],
      handoffs: [
        "The customer chooses which duplicate record to keep.",
        "The account owner approves the cutover date.",
        "I give support a list of fields we left behind.",
      ],
      exceptions: [
        "Duplicate customer codes stop the import.",
        "I hold projects with no matching customer out of the first load.",
        "I pause the move if staff have edited the old system since the final export.",
      ],
      workarounds: [
        "I import codes as text to keep leading zeroes.",
        "I keep a crosswalk from retired codes to the records the customer kept.",
        "I test a failed row on its own in a clean staging area.",
      ],
      knowledge: [
        "I use the old project ID to distinguish jobs with identical names.",
        "I ask for a date with a day above twelve to pin down the date format.",
        "I check the export footer because some systems include a totals row.",
      ],
      friction: [
        "I spend hours matching former staff initials to project owners.",
        "I lose the column mappings when the customer renames headings between exports.",
      ],
      improvements: [
        "I’d like a preview of the customer each project will attach to.",
        "I’d flag changed headings as soon as the final file arrives.",
      ],
    },
  },
  {
    name: "Bram Jansen",
    title: "Service planner",
    company: "Copper Roof Solar",
    team: "Installation planning",
    kind: "own",
    originalDigest:
      "e093ffa4cdf39178f0837d8f2909ab57d425fc171047914b4215b01bf5cf13b1",
    background:
      "You plan home installations for Copper Roof Solar. Yesterday a crew moved to another job, but the scaffold went up outside the original customer’s empty house. You have until the subcontractor closes this afternoon to sort out next week’s changes.",
    groups: {
      responsibilities: [
        "I match each roof type to a crew qualified for it.",
        "I book the electrician for the grid connection.",
        "I keep customers informed about their installation window.",
      ],
      workflow: [
        "I group installations by travel time.",
        "I check the panel delivery date before offering a slot.",
        "I allow half a day for a standard scaffold to go up.",
        "I reserve scaffold access with a subcontractor.",
        "I check tomorrow’s jobs against the wind forecast each afternoon.",
      ],
      tools: [
        "I use Google Maps to estimate the drive between houses.",
        "I colour-code the crews in Outlook.",
        "I keep scaffold booking references in the job card in Simpro.",
      ],
      handoffs: [
        "The survey team supplies the roof measurements.",
        "I send the revised schedule to crew leads each evening.",
        "I give the delivery depot the agreed unloading point.",
      ],
      exceptions: [
        "Postponements require a separate call to cancel scaffolding.",
        "I move roof work when the crew lead calls a weather stop.",
        "I put a job on hold if the survey shows a shared driveway without access permission.",
      ],
      workarounds: [
        "I offer vacant dates to nearby customers.",
        "I pencil in indoor inverter work for wet days.",
        "I ask the scaffolder to transfer a booking if the replacement job is on the same street.",
      ],
      knowledge: [
        "I check school dismissal times for houses on narrow approach roads.",
        "I look for a conservatory in the survey photos before estimating scaffold time.",
        "I count the walk from the van when a house fronts a footpath.",
      ],
      friction: [
        "I often get a cancellation reference after the hire invoice has gone out.",
        "I can’t tell from the crew calendar which scaffolds are still standing.",
      ],
      improvements: [
        "I’d like each date change to open a scaffold cancellation task.",
        "I’d let customers opt into a list for next-day openings.",
      ],
    },
  },
  {
    name: "Amélie Petit",
    title: "Guest services lead",
    company: "Salt Marsh Ferries",
    team: "Group travel",
    kind: "lead",
    originalDigest:
      "186920af18756d38e5804360c386288a8a1f59c4c1035750dc099d88080b4f79",
    background:
      "You lead the group desk at Salt Marsh Ferries on the island route. Yesterday a coach pulled in as its booked sailing left the berth. With two more coaches due, the driver wanted to know whether the whole party could still cross together.",
    groups: {
      responsibilities: [
        "I assign staff to the coach lanes for each departure.",
        "I look after group bookings that span several vehicles.",
        "I handle complaints about missed crossings.",
      ],
      workflow: [
        "We reserve deck space by vehicle length.",
        "I match the coach registration to the group booking on arrival.",
        "The driver confirms passenger numbers at check-in.",
        "We count group members boarding on foot separately.",
        "We issue a replacement boarding code at the terminal.",
      ],
      tools: [
        "I use the sailing manifest to check how many passengers we can still take.",
        "We scan boarding codes with handheld readers at the ramp.",
        "I use a quay radio to reach the loading officer.",
      ],
      handoffs: [
        "The loading officer confirms space before a rebooking.",
        "We record unused group tickets for the accounts team.",
        "I tell the arrivals desk when a group needs help getting ashore.",
      ],
      exceptions: [
        "Late coaches join a standby lane.",
        "I refer coaches with roof boxes for a height check.",
        "We reopen the passenger count if anyone leaves the group after check-in.",
      ],
      workarounds: [
        "I ask the driver to park a luggage trailer separately while we measure it.",
        "I give the tour leader a paper lane card when the display is down.",
        "I ring the island desk to hold a connecting shuttle for a delayed group.",
      ],
      knowledge: [
        "I check whether the quoted length includes a rear bike rack.",
        "I allow extra boarding time for a coach with a side lift.",
        "I check whether the guide’s headcount includes the driver.",
      ],
      friction: [
        "I have to look up each leg separately to see whether a return ticket is still valid.",
        "We struggle to hear radio calls while coaches idle beside the booth.",
      ],
      improvements: [
        "I’d put the standby order on the lane display.",
        "I’d add a trailer length field to the group booking form.",
      ],
    },
  },
  {
    name: "Leo Martins",
    title: "Cataloguer",
    company: "Rainpath Archives",
    team: "Digital collections",
    kind: "own",
    originalDigest:
      "f6a227c75ce05c889f94b80c5d08684cd29f01995eff76988f814f524e412c9c",
    background:
      "You catalogue donated photographs for public search at Rainpath Archives. A donor just corrected the year of an entire album, and a local history group is about to use it for an exhibition. You need to make sure the individual photographs turn up under the right year.",
    groups: {
      responsibilities: [
        "I keep each album in the order the donor supplied.",
        "I write descriptions for photographs with no caption.",
        "I decide which place names to use as search terms.",
      ],
      workflow: [
        "I assign an accession number to each donation.",
        "I number the pages before the album goes for scanning.",
        "I copy dates from the album captions.",
        "I link scans to records using the accession number.",
        "I rebuild the search index after bulk corrections.",
      ],
      tools: [
        "I use AtoM to describe the collection hierarchy.",
        "I inspect the master TIFFs in Photoshop.",
        "I use OpenRefine to spot spelling variants in place names.",
      ],
      handoffs: [
        "The donor signs a release before publication.",
        "I send the scanning technician a list of fold-out pages.",
        "I pass uncertain building identifications to our local history librarian.",
      ],
      exceptions: [
        "I retain disputed dates in a private note.",
        "I leave the year open if the only clue is a processing stamp.",
        "I withhold individual images covered by a donor restriction.",
      ],
      workarounds: [
        "I add a letter to the page number for loose prints tucked between leaves.",
        "I make a temporary contact sheet to match scans with missing filenames.",
        "I use a date range when a caption gives only a decade.",
      ],
      knowledge: [
        "I look for ditto marks that carry a location over from the previous page.",
        "I check the back of a print for a studio address before dating it by its mount.",
        "I distinguish the date of a reprint from the date the picture was taken.",
      ],
      friction: [
        "I have to open each child record to find dates entered separately from the album.",
        "I find captions hard to match when several prints have slipped out of their corners.",
      ],
      improvements: [
        "I’d like a preview of every record a bulk edit would change.",
        "I’d give donors a way to cite a particular frame when suggesting corrections.",
      ],
    },
  },
  {
    name: "Fatima Ali",
    title: "Cleaning contracts manager",
    company: "Cedar Sweep",
    team: "Commercial contracts",
    kind: "lead",
    originalDigest:
      "919b63f8959d869b0c309db6361c1a16eb61f09d548aec7848ba34a714cfdb27",
    background:
      "You manage Cedar Sweep’s overnight cleaning rounds across several shopping streets. A new customer started closing an hour later without changing the service agreement. Last night your crew arrived while shoppers were still at the tills, with three more shops to finish before dawn.",
    groups: {
      responsibilities: [
        "I agree which areas each shop pays us to clean.",
        "I assign a keyholder to each overnight crew.",
        "I arrange cover when a cleaner calls in sick.",
      ],
      workflow: [
        "We plan rounds against contracted access times.",
        "I build travel time into the gaps between shops.",
        "We collect the key sets before leaving the depot.",
        "We record arrival and departure at each shop.",
        "We check disputed invoices against the visit log.",
      ],
      tools: [
        "I use Deputy to publish the rota.",
        "We scan a QR code inside the stockroom to log a visit.",
        "I keep the signed cleaning schedules in SharePoint.",
      ],
      handoffs: [
        "Store managers confirm holiday hours by email.",
        "Crew leads submit completion photos.",
        "I send permanent changes in hours to the contracts administrator for a written amendment.",
      ],
      exceptions: [
        "A locked shop triggers a call to the duty manager.",
        "We keep floor machines off the shop floor while customers are inside.",
        "I report a failed alarm reset before the crew leaves.",
      ],
      workarounds: [
        "We move missed visits to the end of the route.",
        "I swap the order of two nearby shops when a delivery blocks the entrance.",
        "We use a paper sign-in sheet in basements with no signal.",
      ],
      knowledge: [
        "I allow twenty minutes for a freshly washed entrance to dry before opening.",
        "I check the shopping centre’s shutter times separately from the shop hours.",
        "I look for the till area in the photos when a manager disputes a floor clean.",
      ],
      friction: [
        "I have to piece together waiting time from calls because the scanner is indoors.",
        "I have to send a van back to the depot when a relief crew needs a different key set.",
      ],
      improvements: [
        "I’d let crew leads log a locked door from outside.",
        "I’d put a review date on temporary changes to closing hours.",
      ],
    },
  },
  {
    name: "Hugo Silva",
    title: "Order administrator",
    company: "Velvet Kiln Ceramics",
    team: "Wholesale orders",
    kind: "own",
    originalDigest:
      "47e9b11daee795288f244529775be2889218a7f7df07ae1c952a843c3808d074",
    background:
      "You handle restaurant orders at Velvet Kiln Ceramics. The latest firing left you short of matching dinner plates for a restaurant launch. The chef needs enough settings for opening night and the courier collects at four.",
    groups: {
      responsibilities: [
        "I turn chefs’ place-setting requests into quantities by shape.",
        "I quote wholesale prices for custom runs.",
        "I track what we still owe each restaurant after dispatch.",
      ],
      workflow: [
        "I reserve pieces from the finished stock list.",
        "I sort the reserved pieces by glaze batch.",
        "I check the rim diameter against the order.",
        "I print a separate packing slip for each shipment.",
        "I invoice only the pieces dispatched.",
      ],
      tools: [
        "I use Airtable to look up stock by shape and finish.",
        "I weigh packed cartons on a bench scale.",
        "I raise the sales invoices in Xero.",
      ],
      handoffs: [
        "The studio lead confirms the next kiln date.",
        "The buyer must approve any glaze substitution.",
        "I give the packing team a carton count for each delivery address.",
      ],
      exceptions: [
        "I set aside plates that rock on a flat surface.",
        "I hold a custom run until the sample comes back signed.",
        "I reopen the order for replacements when the restaurant reports breakages.",
      ],
      workarounds: [
        "I offer a split shipment when a set is short.",
        "I ask the chef how many covers they need for the first sitting.",
        "I borrow a display piece for an order once the studio clears it for sale.",
      ],
      knowledge: [
        "I compare pale glazes in daylight because the packing lamps make them look warmer.",
        "I stack six plates to spot uneven foot rings.",
        "I allow a day for the kiln to cool before I promise collection.",
      ],
      friction: [
        "I can’t tell how many pieces will pass inspection from the kiln loading sheet.",
        "I spend time matching loose samples to batches after trade fairs.",
      ],
      improvements: [
        "I’d keep a labelled test tile from every firing.",
        "I’d show the earliest complete-set date alongside the stock count.",
      ],
    },
  },
  {
    name: "Anika Shah",
    title: "Festival programmer",
    company: "Lantern Meadow Arts",
    team: "Live programme",
    kind: "own",
    originalDigest:
      "429149fba2c5af0acd77e524ddca934efbf3159b8532a114253cfb9bb507cbff",
    background:
      "You programme performances across five venues for Lantern Meadow Arts. On Saturday a delayed train left one of your bands an hour away with twenty minutes to spare before its set. You had to rearrange the running order while the audience was already queuing.",
    groups: {
      responsibilities: [
        "I choose the acts for each venue.",
        "I negotiate set lengths with agents.",
        "I keep the programme within the artist fee budget.",
      ],
      workflow: [
        "I collect availability from artist agents.",
        "I put fixed departure times into the running order first.",
        "I block out soundchecks before filling the afternoon slots.",
        "I check for clashes between acts sharing a musician.",
        "I update the public timetable through the ticketing site.",
      ],
      tools: [
        "I use Airtable to track offers and confirmed bookings.",
        "I lay out all five stages side by side in Google Sheets.",
        "I keep the latest technical riders in Dropbox.",
      ],
      handoffs: [
        "Venue leads confirm changeover times.",
        "Moving a set requires approval from both performers affected.",
        "I send the stage managers a running order with a revision time.",
      ],
      exceptions: [
        "I cut off amplified sets at the venue’s noise curfew.",
        "I hold the doors if the soundcheck overruns into admission time.",
        "I ask production to reassess the slot when an act brings extra players.",
      ],
      workarounds: [
        "I keep a reserve act for cancellations.",
        "Printed programmes get handwritten inserts after the print deadline.",
        "I ask the compère to cover gaps of up to ten minutes.",
      ],
      knowledge: [
        "I allow a longer changeover when the incoming drummer brings a full kit.",
        "I time the backstage route between venues with the public shortcuts closed.",
        "I check the last train home before offering a late slot to a local act.",
      ],
      friction: [
        "I often learn about shared backing musicians only when the riders arrive.",
        "I can’t reach people who saved a screenshot of the first timetable.",
      ],
      improvements: [
        "I’d ask agents for the full touring line-up at booking.",
        "I’d put a live running order on the screens by each queue.",
      ],
    },
  },
  {
    name: "Casper Lund",
    title: "Customer operations lead",
    company: "Spruce Box Rentals",
    team: "Storage units",
    kind: "lead",
    originalDigest:
      "f1f9da228c74391d0c07c4018199f775381fd516908f98d36d88dd9a74473231",
    background:
      "You oversee move-ins at both Spruce Box Rentals sites. This morning a customer arrived with a vanload of furniture that wouldn’t fit in the reserved unit. The next van was already waiting for the unloading bay.",
    groups: {
      responsibilities: [
        "I manage the unloading slots at both sites.",
        "I settle disputes over the condition of a unit at move-in.",
        "I organise staff cover for weekend handovers.",
      ],
      workflow: [
        "We allocate units from the live vacancy map.",
        "I check the customer’s arrival time against the lift booking.",
        "We walk the customer to the unit before unloading.",
        "We record the key number when we hand it over.",
        "We reconcile keys against occupied units every Friday.",
      ],
      tools: [
        "I use SiteLink to look up rental agreements.",
        "We keep the spare keys in a numbered cabinet.",
        "I use Outlook to book the goods lift.",
      ],
      handoffs: [
        "Site staff inspect empty units before handover.",
        "The customer signs an amended agreement for extra space.",
        "Billing needs both unit numbers on one account.",
      ],
      exceptions: [
        "I take a unit off the map if staff find damp patches.",
        "We release a missed unloading slot after thirty minutes.",
        "I check written authority before releasing keys to anyone else.",
      ],
      workarounds: [
        "We offer adjacent units when a larger space is unavailable.",
        "I mark out the unit footprint with tape in the loading bay.",
        "I check the other site for ground-floor space when the lift is out.",
      ],
      knowledge: [
        "I measure the narrowest turn on the way in for long sofas.",
        "I check the door opening separately from the unit’s internal width.",
        "I ask whether tables come apart before estimating the floor space needed.",
      ],
      friction: [
        "I have to ring the other site to find out how many trolleys are free.",
        "We lose bay time when a customer has to go back to reception for paperwork.",
      ],
      improvements: [
        "I’d add doorway dimensions to the vacancy map.",
        "I’d let customers sign for extra space on a tablet at the unit.",
      ],
    },
  },
  {
    name: "Elena Rossi",
    title: "Translation project manager",
    company: "Quiet Harbour Languages",
    team: "Localisation",
    kind: "own",
    originalDigest:
      "7860fad04905bbcb0f09c4d010fc5a77627888a746a01ea4e613c30340cfe4d7",
    background:
      "You manage multilingual product manuals at Quiet Harbour Languages. Three translators had started work when the client sent a revised source document. The printer still expects all language editions on Friday, and the diagrams have already gone to layout.",
    groups: {
      responsibilities: [
        "I agree which language editions the client needs.",
        "I book translators with experience in the product range.",
        "I quote for revisions that arrive after work has started.",
      ],
      workflow: [
        "I freeze a copy of the source at project launch.",
        "I count new words in the translation tool.",
        "I assign a delivery date to each language.",
        "I compare revised files against the frozen source.",
        "I check page breaks in the exported PDFs.",
      ],
      tools: [
        "I use Trados Studio to check for missing formatting tags.",
        "I keep approved terms in MultiTerm.",
        "I use Acrobat to mark layout corrections.",
      ],
      handoffs: [
        "The client approves terminology before work starts.",
        "A second linguist reviews each language.",
        "I send the typesetter a separate folder for each approved language.",
      ],
      exceptions: [
        "I hold a chapter if the figure numbers disagree with the text.",
        "I query any change to a measurement with the client.",
        "I reopen the affected languages if the client withdraws an approved term.",
      ],
      workarounds: [
        "I send only changed segments back to translators.",
        "I give translators a screenshot for labels embedded in a diagram.",
        "I supply the typesetter with a shorter approved heading when the original wraps onto three lines.",
      ],
      knowledge: [
        "I check repeated words like ‘open’ in context because a label and an instruction can need different translations.",
        "I look for shifted segment boundaries before counting a whole paragraph as new.",
        "I compare model numbers character by character because the spellchecker skips them.",
      ],
      friction: [
        "I spend time tracing comments that refer to page numbers from an earlier proof.",
        "I have to chase separate replies when several translators ask about the same part.",
      ],
      improvements: [
        "I’d ask the client to include section numbers in the revision log.",
        "I’d share a single query sheet across all language teams.",
      ],
    },
  },
];

// Only upgrade exact copies of the original six-fact starter revisions.
export const legacyPersonaDigests: ReadonlyMap<string, string> = new Map(
  scenarios.map(({ name, originalDigest }) => [name, originalDigest])
);

export const seedPersonas: readonly PersonaInput[] = scenarios.map(
  ({ groups, originalDigest: _original, ...profile }) => ({
    ...profile,
    facts: personaTopics.flatMap((topic) => groups[topic]),
    factGuides: personaTopics.flatMap((topic) =>
      groups[topic].map(() => ({ topic, depth: topicDepths[topic] }))
    ),
  })
);
