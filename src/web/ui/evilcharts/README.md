# EvilCharts

The area and the bar chart of [EvilCharts](https://evilcharts.com) at commit
[`4c2dd7c`](https://github.com/legions-developer/evilcharts/tree/4c2dd7c), under the MIT licence
in [`LICENSE`](LICENSE). They were cut down to what the pages use:

- One series, one colour. Legends, brushes, loading states and the other fills are gone.
- Colours are set on the element. The original writes a `<style>` element, which our policy blocks.
- The time axis is a real one, so a time without samples is a gap of its true width.
