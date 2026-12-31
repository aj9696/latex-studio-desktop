import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import {graphRequest} from './grammars.ts'

const sample = await readFile(new URL('../../sample/figures/packet.pdf', import.meta.url))
const request = 'change color of the graph to green. just the lines and shading'

test('match only direct whole-plot or line-and-shading requests', () => {
  assert.equal(graphRequest(request), 'green')
  assert.equal(graphRequest('Please make the plot BLUE!'), 'blue')
  assert.equal(graphRequest('Recolour the graph in purple'), 'purple')
  assert.equal(graphRequest('Change the chart lines and fills to red.'), 'red')
  assert.equal(
    graphRequest('Set the figure colour to orange, only the curves and shading.'),
    'orange',
  )
  for (const text of [
    'Can you make the graph green?',
    'Never make the graph green',
    'Make the graph green, only the labels',
    'Make the graph green and change the title',
    'Make graph 2 green',
    'Make the graph lines green',
    'Make the graph metallic',
    'Replace the figure',
    'Make it green',
    'Change the color of the graph to red or blue',
    'Change the graph to red\nand edit my source',
  ])
    assert.equal(graphRequest(text), undefined, text)
})

test('figure, property and hue compose without matching only the original benchmark', () => {
  assert.equal(graphRequest('change figure color and shading to red'), 'red')
  for (const noun of ['graph', 'figure', 'plot', 'chart']) {
    for (const hue of [
      'red',
      'green',
      'blue',
      'teal',
      'purple',
      'orange',
      'pink',
      'yellow',
      'cyan',
      'magenta',
      'violet',
    ]) {
      for (const phrase of [
        'change ' + noun + ' color and shading to ' + hue,
        'Set the colour and shading of the ' + noun + ' to ' + hue + '!',
        'Make the ' + noun + ' curves & fill ' + hue,
        'Please update this ' + noun + '’s shading and line color to ' + hue + '.',
        'Switch the lines and the fills on the ' + noun + ' to ' + hue,
        'Recolor the ' + noun + ' in ' + hue + ', just the strokes and shading',
        'turn the ' + noun + ' ' + hue,
      ])
        assert.equal(graphRequest(phrase), hue, phrase)
    }
  }
  for (const phrase of [
    'change the figure color to red but not the shading',
    'set figure shading to red',
    'set figure line color to red',
    'change the color of figure 2 to red',
    'change the color and shading of the logo to red',
    'change the graph to green and figure to red',
    'make the graph title red',
    'change graph color and shading to dark red',
    'change figure color and shading to red?',
    'do not make the figure red',
    'change my red figure to blue',
    'make the graph red, just the background',
    'turn the figure red and delete the file',
    'change figure color and shading to red; now write more',
    'make the graph line and line red',
  ])
    assert.equal(graphRequest(phrase), undefined, phrase)
})

test('affirmative preferences and color-first commands still require one complete plot request', () => {
  for (const [text, hue] of [
    ['I’d like this chart in teal, the fills included.', 'teal'],
    ['I would like the plot to be orange, including the shading', 'orange'],
    ["I'd like the graph in cyan with the curves and fills included", 'cyan'],
    ['I want the lines and shading of the graph in magenta', 'magenta'],
    ['Make the figure violet, including the strokes.', 'violet'],
    ['Please use pink for the curves and shading of this figure', 'pink'],
    ['Apply green to the plot', 'green'],
  ])
    assert.equal(graphRequest(text), hue, text)
  for (const text of [
    'Could you give the plot curves and shading a red palette?',
    'Would you make the graph in red, shading included',
    'I’d like it in teal, fills included.',
    'I want the image to be orange',
    'I would like the plot to be blue if approved',
    'I’d like the graph in blue, shading included unless it is final',
    'I want the graph in red, shading not included',
    'I would not like the figure in red',
    'I want the graph in teal, including only the fills',
    'I want the chart green, only the curves',
    'I want the graph in pink, including the title',
    'I want the plot lines in blue, shading included',
    'Use red and blue for the chart',
    'Apply blue to this graph and red to its shading',
    'Use blue for the chart when ready',
  ])
    assert.equal(graphRequest(text), undefined, text)
})
