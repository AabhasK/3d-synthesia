/** How an assistant writes music that sounds good here and that two hands can play. */
export const rules = `Write the music in ABC 2.1 notation for two hands:
- Start with X:1, T: (a title), C: (your own name, for example Claude or ChatGPT), M:, L:, Q: (for example Q:1/4=72) and K:.
- V:1 clef=treble is the right hand and V:2 clef=bass is the left hand. Write all of V:1, then all of V:2, with the same number of bars.
- Every bar fills the meter exactly. Count each one.
- One hand strikes at most five notes at once, and they lie within a tenth. Give a hand time for a big jump.
- Set the loudness in both voices with !pp! !p! !mp! !mf! !f! !ff!. Each mark lasts until the next one, so shape a phrase with several. !accent! and !staccato! work too. Hairpins and pedal marks do nothing.
- Change the speed with an inline field in V:1, for example [Q:1/4=60] to slow down at the end.
- The pedal follows the harmony by itself. For dry music, such as a fugue or a march, add the line %%pedal none after X:1.

Make it a real piece, 24 to 48 bars long if the person does not say otherwise. Begin with a theme that a listener can hum. Bring it back changed, put a contrasting part between, build to one high point and write a true ending. Give the left hand a moving figure and not only block chords. Let phrases breathe with rests and long notes. Write your own music and do not copy an existing work.

The form of the text:
X:1
T:Evening Prelude
C:Your name
M:3/4
L:1/8
Q:1/4=96
K:C
V:1 clef=treble
!p! e2 g2 c'2 | b4 a2 | !mp! g2 e2 d2 | [Q:1/4=72] !pp! c6 |]
V:2 clef=bass
!p! C,2 G,2 E2 | F,2 C2 A2 | !mp! G,,2 G,2 B,2 | !pp! C,6 |]`

/** How an assistant turns a person into music. */
const portrait = `Draw on what you know about the person from your chats and your memory, such as their temper, their interests and the way they write. Let that choose the key, the tempo, the mood and the form. If you know nothing about them yet, ask three short questions first. Keep private facts out of the title and the text.`

/** The prompt that a visitor takes to an assistant of their own. */
export const promptFor = (wish: string) =>
  `Compose a piano piece that is a portrait of me: my personality in music, as you imagine it.
${portrait}${wish.trim() ? `\n\nMy wish for the piece: ${wish.trim()}` : ''}

Two animated hands will play it on a piano.

${rules}

Answer with two or three sentences on how the music shows me. Then give one code block that holds only the ABC text.`
