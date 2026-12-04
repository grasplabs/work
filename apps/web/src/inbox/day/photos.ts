// The sample day's people, each with a face: free photos from Unsplash
// (Unsplash License), cropped to the face and kept in public/inbox-people,
// where sources.json names each photo, its page and its photographer.
// Anyone else keeps their initials.

const photos: Record<string, string> = {
  "Sanne de Wit": "/inbox-people/sanne.jpg",
  "Lisa Martens": "/inbox-people/lisa.jpg",
  "Femke de Groot": "/inbox-people/femke.jpg",
  "Marieke de Boer": "/inbox-people/marieke.jpg",
  "Sophie Bakker": "/inbox-people/sophie.jpg",
  "Eva Jansen": "/inbox-people/eva.jpg",
  "Thomas Smit": "/inbox-people/thomas.jpg",
  "Daan Visser": "/inbox-people/daan.jpg",
  "Joost Kramer": "/inbox-people/joost.jpg",
};

/** A sample person's photo, by their name; none for anyone else. */
export const photoOf = (name: string): string | undefined => photos[name];
