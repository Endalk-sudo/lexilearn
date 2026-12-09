import { describe, it, expect } from 'vitest'
import { parseCsv } from '@/features/library/lib/csv-parser'

describe('parseCsv', () => {
  it('parses fixed column order without a header', () => {
    const rows = parseCsv('serendipity, noun, a happy accident')
    expect(rows).toEqual([
      { word: 'serendipity', pos: 'noun', definition: 'a happy accident' },
    ])
  })

  it('detects a header row and maps out-of-order columns', () => {
    const rows = parseCsv('word,definition,pos\nserendipity,a happy accident,noun')
    expect(rows).toEqual([
      { word: 'serendipity', pos: 'noun', definition: 'a happy accident' },
    ])
  })

  it('does not swallow a data row for the English word "word"', () => {
    // A header needs 2+ recognised columns; `noun` alone is not enough.
    const rows = parseCsv('word,noun,a thing said')
    expect(rows).toHaveLength(1)
    expect(rows[0].word).toBe('word')
  })

  it('honours quotes containing the delimiter', () => {
    const rows = parseCsv('"serendipity", noun, "a happy ""accident"", really"')
    expect(rows[0].definition).toBe('a happy "accident", really')
  })

  it('uses one delimiter per file (majority wins)', () => {
    const rows = parseCsv('apple\tnoun\ta fruit\npear\tnoun\ta fruit')
    expect(rows).toEqual([
      { word: 'apple', pos: 'noun', definition: 'a fruit' },
      { word: 'pear', pos: 'noun', definition: 'a fruit' },
    ])
  })

  it('skips blank and delimiter-only lines', () => {
    const rows = parseCsv('apple, noun, a fruit\n,,,\n\npear, noun, a fruit')
    expect(rows.map((r) => r.word)).toEqual(['apple', 'pear'])
  })

  it('supports header aliases', () => {
    const rows = parseCsv('word,part of speech,meaning\napple,noun,a fruit')
    expect(rows[0]).toMatchObject({ word: 'apple', pos: 'noun', definition: 'a fruit' })
  })

  it('parses category and tags column', () => {
    const rows = parseCsv('word,definition,category\napple,a fruit,food | health')
    expect(rows[0]).toMatchObject({ word: 'apple', definition: 'a fruit', categories: 'food | health' })
  })

  it('parses the bundled docs/ CEFR deck header', () => {
    const rows = parseCsv(
      'word,pos,definition,example,ipa,cefr,synonyms,antonyms,amharic,categories\n' +
        'abstain from,verb,"To restrain oneself from something.","Three members abstained from the vote.",/əbˈsteɪn/,B2,"refrain from | forgo","indulge in",መተው,food | health',
    )
    expect(rows).toEqual([
      {
        word: 'abstain from',
        pos: 'verb',
        definition: 'To restrain oneself from something.',
        example: 'Three members abstained from the vote.',
        ipa: '/əbˈsteɪn/',
        cefr: 'B2',
        synonyms: 'refrain from | forgo',
        antonyms: 'indulge in',
        amharic: 'መተው',
        categories: 'food | health',
      },
    ])
  })

  it('parses aliased underscored headers behind a Rank column', () => {
    const rows = parseCsv(
      'Rank,Word,Part_Of_Speech,CEFR_Level,Definition,Example_Sentence,Contextual_Meaning\n' +
        '1,abstain from,verb,B2,"To restrain oneself from something.",Three members abstained from the vote.,refrain from | forgo',
    )
    expect(rows).toEqual([
      {
        word: 'abstain from',
        pos: 'verb',
        cefr: 'B2',
        definition: 'To restrain oneself from something.',
        example: 'Three members abstained from the vote.',
        synonyms: 'refrain from | forgo',
      },
    ])
  })

  it('strips a UTF-8 BOM before header detection', () => {
    const rows = parseCsv('\uFEFFword,definition\napple,a fruit')
    expect(rows).toEqual([{ word: 'apple', definition: 'a fruit' }])
  })

  it('keeps a quoted newline inside one field', () => {
    const rows = parseCsv('word,definition\napple,"a fruit\nthat grows on trees"')
    expect(rows).toHaveLength(1)
    expect(rows[0].definition).toBe('a fruit\nthat grows on trees')
  })

  it('does not split on a newline inside quotes in the header row', () => {
    const rows = parseCsv('"word","definition"\napple,a fruit')
    expect(rows).toEqual([{ word: 'apple', definition: 'a fruit' }])
  })

  it('never lets a data row re-map the columns once a header is read', () => {
    const rows = parseCsv('word,definition\napple,a fruit\nmeaning,synonym | gloss\npear,a fruit')
    expect(rows.map((r) => r.word)).toEqual(['apple', 'meaning', 'pear'])
    expect(rows[1].definition).toBe('synonym | gloss')
  })
})
