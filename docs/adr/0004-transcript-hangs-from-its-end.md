# The transcript hangs from its end

The conversation transcript is drawn by its own virtualized list
(`components/transcript-list/`), whose scroller is a reversed column
(`flex-direction: column-reverse`) holding one child in the usual order. Its
scroll offset counts from the end: 0 on the last message, negative above. Only
the rows around the view are mounted; a blank box on each side takes the room
of the others.

A transcript is read from its end and changes size all the time, mostly above
or at that end: rows mount at their real height in place of an estimate, history
pages land, images and visuals load, a reply streams in. Hung from its end, none
of that moves what is on screen, and none of it needs a scroll write: the
browser holds the view, on its own scrolling thread, on every platform.

What the browser cannot hold is a change **below** the reader's place while they
are scrolled up. `ViewHold` measures how far their place moved, once per frame
and before it is painted, and puts it back.

## Consequences

- `TranscriptScroll` is the only owner of the scroll offset, on every platform.
  Nothing else writes it, and there is no per-platform branch.
  `scroll-writes.test.ts` checks the folders of the transcript and of the
  session around it: add a file that acts on the transcript from elsewhere.
- The offset is never written while the reader scrolls. iOS scrolls on another
  thread: a write under its momentum lands late or is overwritten, and showed as
  jumps of hundreds of pixels. A change to make up for is taken off the
  content's end (a negative margin) and becomes scroll offset at rest. Two
  writes do not wait: a jump the reader asks for, which ends the momentum first,
  and a mouse wheel that runs into the shortened end, where no momentum is at
  stake.
- The reader's place is an element, not a row: a reply can be several screens
  tall, and an image loading higher up in it must not move the paragraph read.
- Whether the view follows the end is told by its distance from it, whatever
  input moved it: input the document never sees (a wheel inside a visual's
  frame) counts like any other. Moving away lets go of the end; only heading back
  to it and getting near follows again, and the view then goes the rest of the
  way. A distance that changed with nobody scrolling, such as a card folding
  below the reader, says nothing (`EndFollow`).
- Input only tells what the reader acts on. When the change they asked for comes
  (an unfolding, a message fetched whole), that element stays under their
  pointer, even at the end, which the view then stops following.
- A tab that is not shown has no layout: nothing is read or moved there, and what
  was under way is finished when it shows. A transcript moved to another pane
  loses its offset without an event, and puts it back when told of the move
  (`tab-moves.ts`).
- Code that reads the scroller must expect a negative `scrollTop`.
- Estimated heights only size the scrollbar and the first screen of rows. A wrong
  one is not visible.
- While the view follows the end, rows before history that is not loaded yet are
  not shown: a turn of folded steps can leave that gap on screen, and they would
  only be pushed away as it fills.
- An element of a row that settles after its first layout still moves what sits
  above it at the end. Rows therefore take their final height in the commit that
  mounts them wherever it can be known: image sizes come with the history page
  (`imageSizes`), the heights of visuals and images are remembered on the device,
  and a block that measures itself does so before it is painted.

## Considered options

`react-virtuoso`, used before and still used by the other lists, anchors to the
top of the content. Every row measured above the view then moves it, and has to
be compensated. Off iOS a guard on top of it did that (about 2,000 lines, with a
preview of the last rows to cover the list's opening frames); on iOS, where such
writes fight the momentum, nothing could, and opening or scrolling a
conversation jumped.

Native scroll anchoring (`overflow-anchor`) needs iOS 27, and does not run at the
offset 0, where a conversation opens. It is turned off, as two mechanisms
correcting the same change would move the view.

Mounting every row and leaving the rest to `content-visibility` keeps thousands
of rows, frames and images alive in a long conversation, which a phone's memory
does not allow.
