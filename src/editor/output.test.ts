import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyName, linkedSide, sizeError } from './output.ts'

test('Copy names preserve an unambiguous extension and fit within 255 UTF-8 bytes', () => {
  assert.equal(copyName('test.v1.jpeg', 'PNG'), 'test.v1-edited.png')
  assert.equal(copyName('.. .png', 'JPEG'), 'image-edited.jpg')
  assert.equal(copyName(' Пример\u202e.png', 'JPEG'), 'Пример_-edited.jpg')
  assert.equal(copyName('file\u200f?.jpeg', 'PNG'), 'file__-edited.png')
  assert.equal(copyName('a'.repeat(250) + '.png', 'PNG'), 'a'.repeat(244) + '-edited.png')
  for (const cluster of ['Ы', '漢', '👩‍💻']) {
    const name = copyName(cluster.repeat(160) + '.jpeg', 'JPEG')
    assert.equal(name, cluster.repeat(Math.floor(244 / Buffer.byteLength(cluster))) + '-edited.jpg')
    assert.ok(Buffer.byteLength(name) <= 255)
  }
})

test('Linked dimensions round from the original ratio and accept only bounded custom sizes', () => {
  const size = { width: 3, height: 2 }
  assert.equal(linkedSide('width', '1', size), '1')
  assert.equal(linkedSide('height', '5', size), '8')
  assert.equal(linkedSide('width', '0', size), '')
  assert.equal(sizeError({ width: 8000, height: 8000 }, size), undefined)
  assert.ok(sizeError({ width: 8000, height: 8001 }, size))
  assert.ok(sizeError({ width: 16385, height: 1 }, size))
  const panorama = { width: 18000, height: 700 }
  assert.equal(sizeError(panorama, panorama), undefined)
})
