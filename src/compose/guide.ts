/** The notation that the page plays. The connector shows this too, so it states facts and gives no orders. */
export const notation = `The music is ABC 2.1 notation for two hands:
- The header has X:1, T: (a title), C: (the name of the composer, for example Claude or ChatGPT), M:, L:, Q: (for example Q:1/4=72) and K:.
- V:1 clef=treble is the right hand and V:2 clef=bass is the left hand. All of V:1 comes first, then all of V:2, with the same number of bars.
- Every bar fills the meter exactly.
- One hand strikes at most five notes at once, and they lie within a tenth. A big jump needs time.
- !pp! !p! !mp! !mf! !f! !ff! set the loudness of one voice until its next mark. !accent! and !staccato! work too. Hairpins and pedal marks have no effect.
- An inline field in V:1 changes the speed, for example [Q:1/4=60] to slow down at the end.
- The pedal follows the harmony by itself. The line %%pedal none after X:1 turns it off, for example for a fugue or a march.

An example:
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

/** How to write music that sounds good here. Only the prompt has this. */
const craft = `Count each bar. Shape a phrase with several loudness marks, in both voices.

Make it a real piece, 24 to 48 bars long if I do not say otherwise. Begin with a theme that a listener can hum. Bring it back changed, put a contrasting part between, build to one high point and write a true ending. Give the left hand a moving figure and not only block chords. Let phrases breathe with rests and long notes. Write your own music and do not copy an existing work.`

/** How an assistant turns a person into music. */
const portrait = `Draw on what you know about the person from your chats and your memory, such as their temper, their interests and the way they write. Let that choose the key, the tempo, the mood and the form. If you know nothing about them yet, ask three short questions first. Keep private facts out of the title and the text.`

/** The prompt that a visitor takes to an assistant of their own. */
export const promptFor = (wish: string) =>
  `Compose a piano piece that is a portrait of me: my personality in music, as you imagine it.
${portrait}${wish.trim() ? `\n\nMy wish for the piece: ${wish.trim()}` : ''}

Two animated hands will play it on a piano.

${notation}

${craft}

Answer with two or three sentences on how the music shows me. Then give one code block that holds only the ABC text.`
