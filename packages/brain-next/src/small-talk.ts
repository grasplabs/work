// The words of small talk in the five languages recall reads: greetings,
// thanks, yes and no, please, praise, goodbyes, and the words a follow-up
// points back with ("that one", "anything else", "look that up"). A
// question of these and stop words alone ("Thanks!", "ok, go ahead",
// "Danke schön!", "what about that one?") asks about nothing by itself,
// so recall searches nothing for it (words.ts `termsOf`): a follow-up is
// searched in the words the chat's analysis gives it instead (core's
// turn-recall.ts). They never change how a question with any other word
// is searched or ranked: "Good morning, when does the depot open?" asks
// as it did. Fixed, as the stop words are, so what counts as small talk
// never depends on what the store holds.

/** Each language's words of small talk, space-separated, as written. */
export const smallTalkWordLists = {
  english: [
    "hi hello hey hiya yo howdy morning afternoon evening night good day",
    "bye goodbye later soon tomorrow tonight see cheers thanks thank thx ty",
    "ok okay k kk alright fine sure yes yeah yep yup nope please pls",
    "great cool nice perfect awesome excellent lovely brilliant super",
    "wonderful amazing fantastic splendid neat got understood noted right",
    "go ahead sounds well done agreed indeed exactly true absolutely",
    "welcome sorry apologies never mind lot much many really will",
    "let know shall keep up work thumbs np wow haha lol one ones now",
    "anything something else look",
  ].join(" "),
  dutch: [
    "hoi hallo hey hee hai goedemorgen goedemiddag goedenavond goedenacht",
    "morgen middag avond nacht goede goed dag doei ciao ziens straks later",
    "bedankt dank dankjewel dankuwel bedankje wel thanks merci oke okee ok",
    "prima top super mooi fijn helemaal duidelijk nee graag alsjeblieft",
    "alstublieft sorry excuses sorrie klopt akkoord ga gaan gang lekker",
    "topper perfect geweldig gaaf tof netjes hartelijk vriendelijk",
    "zeker inderdaad precies goedzo laat",
  ].join(" "),
  german: [
    "hallo hi hey moin servus gruss gruezi guten morgen tag abend gute nacht",
    "danke dankeschon vielen dank schon bitte bitteschon gerne gern ok okay",
    "klar super toll prima perfekt genau nein tschuss ciao bis gleich",
    "spater bald entschuldigung sorry passt gut los wunderbar klasse",
    "herzlichen verstanden einverstanden richtig stimmt jawohl",
  ].join(" "),
  french: [
    "bonjour salut coucou bonsoir bonne nuit journee soiree merci beaucoup",
    "bien ok okay oui non accord parfait super genial top cool excellent",
    "revoir bientot demain plait svp volontiers desole pardon allez vas",
    "entendu compris tres exactement vraiment bravo ciao",
  ].join(" "),
  spanish: [
    "hola buenos buenas dias tardes noches gracias muchas muchisimas mil",
    "ok vale si no perfecto genial estupendo bien claro adios hasta luego",
    "manana pronto favor nada perdon siento dale venga listo entendido",
    "exacto vale genial bueno chao",
  ].join(" "),
};
