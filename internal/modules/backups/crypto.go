package backups

import (
	"bufio"
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os"

	"golang.org/x/crypto/argon2"
)

var (
	encryptedMagicV1 = []byte("PANEL-BACKUP-AESGCM-1\n")
	encryptedMagicV2 = []byte("PANEL-BACKUP-AESGCM-2\n")
	// encryptedMagic aliases v1 for backward-compatible tests/helpers.
	encryptedMagic = encryptedMagicV1
)

const (
	// maxEncryptedSegmentBytes is the largest length-prefixed segment the v1 backup
	// format can represent (the prefix is a uint32).
	maxEncryptedSegmentBytes = uint64(math.MaxUint32)
	// streamChunkSize is the plaintext chunk size for v2 streaming AES-GCM encryption.
	streamChunkSize = 1024 * 1024 // 1 MiB
	// maxStreamChunkSize caps header-declared chunk size to prevent OOM on crafted inputs.
	maxStreamChunkSize = 16 * 1024 * 1024 // 16 MiB
)

type encryptedHeader struct {
	Salt  []byte
	Nonce []byte
}

func encryptBytes(plain []byte, password string) ([]byte, error) {
	if password == "" {
		return nil, errors.New("password is required")
	}
	var out bytes.Buffer
	if err := encryptStream(bytes.NewReader(plain), &out, password); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func encryptStream(src io.Reader, dst io.Writer, password string) error {
	if password == "" {
		return errors.New("password is required")
	}
	salt := make([]byte, 16)
	noncePrefix := make([]byte, 8)
	if _, err := rand.Read(salt); err != nil {
		return err
	}
	if _, err := rand.Read(noncePrefix); err != nil {
		return err
	}
	aead, err := backupAEAD(password, salt)
	if err != nil {
		return err
	}

	bw := bufio.NewWriterSize(dst, 256*1024)
	if _, err := bw.Write(encryptedMagicV2); err != nil {
		return err
	}
	if err := writeBytes(bw, salt); err != nil {
		return err
	}
	if err := writeBytes(bw, noncePrefix); err != nil {
		return err
	}
	if err := binary.Write(bw, binary.BigEndian, uint32(streamChunkSize)); err != nil {
		return err
	}

	buf := make([]byte, streamChunkSize)
	var chunkIndex uint32
	for {
		n, readErr := io.ReadFull(src, buf)
		isFinal := false
		if readErr == io.EOF || readErr == io.ErrUnexpectedEOF {
			isFinal = true
		} else if readErr != nil {
			return readErr
		}
		nonce := makeStreamNonce(noncePrefix, chunkIndex)
		aad := makeStreamAAD(chunkIndex, isFinal)
		ct := aead.Seal(nil, nonce, buf[:n], aad)
		var flag byte
		if isFinal {
			flag = 1
		}
		if err := bw.WriteByte(flag); err != nil {
			return err
		}
		if err := writeBytes(bw, ct); err != nil {
			return err
		}
		if isFinal {
			break
		}
		if chunkIndex == math.MaxUint32 {
			return errors.New("backup archive exceeds maximum stream chunk count")
		}
		chunkIndex++
	}
	return bw.Flush()
}

func encryptFile(srcPath, dstPath, password string) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if err := encryptStream(src, dst, password); err != nil {
		_ = dst.Close()
		_ = os.Remove(dstPath)
		return err
	}
	if err := dst.Sync(); err != nil {
		_ = dst.Close()
		_ = os.Remove(dstPath)
		return err
	}
	return dst.Close()
}

func decryptBytes(raw []byte, password string) ([]byte, error) {
	if !isEncryptedBackup(raw) {
		return raw, nil
	}
	var out bytes.Buffer
	if err := decryptStream(bytes.NewReader(raw), int64(len(raw)), &out, password); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func decryptFile(srcPath, dstPath, password string) (bool, error) {
	info, err := os.Stat(srcPath)
	if err != nil {
		return false, err
	}
	src, err := os.Open(srcPath)
	if err != nil {
		return false, err
	}
	defer src.Close()

	encrypted, prefix, err := peekEncryptedHeader(src)
	if err != nil {
		return false, err
	}
	if !encrypted {
		return false, nil
	}
	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return true, err
	}
	combined := io.MultiReader(bytes.NewReader(prefix), src)
	if err := decryptStream(combined, info.Size(), dst, password); err != nil {
		_ = dst.Close()
		_ = os.Remove(dstPath)
		return true, err
	}
	if err := dst.Close(); err != nil {
		_ = os.Remove(dstPath)
		return true, err
	}
	return true, nil
}

func isEncryptedFile(path string) (bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer f.Close()
	enc, _, err := peekEncryptedHeader(f)
	return enc, err
}

func peekEncryptedHeader(r io.Reader) (bool, []byte, error) {
	maxLen := len(encryptedMagicV1)
	if len(encryptedMagicV2) > maxLen {
		maxLen = len(encryptedMagicV2)
	}
	buf := make([]byte, maxLen)
	n, err := io.ReadFull(r, buf)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return false, nil, err
	}
	prefix := buf[:n]
	return isEncryptedBackup(prefix), prefix, nil
}

func decryptStream(src io.Reader, totalSize int64, dst io.Writer, password string) error {
	br := bufio.NewReaderSize(src, 256*1024)
	headerLen := len(encryptedMagicV2)
	magicBuf := make([]byte, headerLen)
	n, err := io.ReadFull(br, magicBuf)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return err
	}
	prefix := magicBuf[:n]
	if bytes.Equal(prefix, encryptedMagicV2) {
		if password == "" {
			return errPasswordRequired
		}
		return decryptStreamV2(br, dst, password)
	}
	if bytes.Equal(prefix, encryptedMagicV1) {
		if password == "" {
			return errPasswordRequired
		}
		remaining := uint64(0)
		if totalSize > int64(len(encryptedMagicV1)) {
			remaining = uint64(totalSize - int64(len(encryptedMagicV1)))
		}
		return decryptStreamV1(br, remaining, dst, password)
	}
	// Plaintext archive
	if _, err := dst.Write(prefix); err != nil {
		return err
	}
	_, err = io.Copy(dst, br)
	return err
}

func decryptStreamV1(r io.Reader, remaining uint64, dst io.Writer, password string) error {
	salt, err := readBytes(r, remaining)
	if err != nil {
		return err
	}
	if uint64(len(salt))+4 <= remaining {
		remaining -= uint64(len(salt)) + 4
	}
	nonce, err := readBytes(r, remaining)
	if err != nil {
		return err
	}
	if uint64(len(nonce))+4 <= remaining {
		remaining -= uint64(len(nonce)) + 4
	}
	ciphertext, err := readBytes(r, remaining)
	if err != nil {
		return err
	}
	aead, err := backupAEAD(password, salt)
	if err != nil {
		return err
	}
	plain, err := aead.Open(nil, nonce, ciphertext, encryptedMagicV1)
	if err != nil {
		return errPasswordInvalid
	}
	_, err = dst.Write(plain)
	return err
}

func decryptStreamV2(r *bufio.Reader, dst io.Writer, password string) error {
	salt, err := readBytes(r, 64)
	if err != nil {
		return errArchiveInvalid
	}
	noncePrefix, err := readBytes(r, 16)
	if err != nil || len(noncePrefix) != 8 {
		return errArchiveInvalid
	}
	var chunkSize uint32
	if err := binary.Read(r, binary.BigEndian, &chunkSize); err != nil {
		return errArchiveInvalid
	}
	if chunkSize == 0 || chunkSize > maxStreamChunkSize {
		return errArchiveInvalid
	}
	aead, err := backupAEAD(password, salt)
	if err != nil {
		return err
	}
	maxCiphertext := uint64(chunkSize) + uint64(aead.Overhead())
	bw := bufio.NewWriterSize(dst, 256*1024)
	var chunkIndex uint32
	for {
		flag, err := r.ReadByte()
		if err != nil {
			return errArchiveInvalid
		}
		if flag != 0 && flag != 1 {
			return errArchiveInvalid
		}
		isFinal := flag == 1
		ct, err := readBytes(r, maxCiphertext)
		if err != nil {
			return errArchiveInvalid
		}
		nonce := makeStreamNonce(noncePrefix, chunkIndex)
		aad := makeStreamAAD(chunkIndex, isFinal)
		plain, err := aead.Open(nil, nonce, ct, aad)
		if err != nil {
			if chunkIndex == 0 {
				return errPasswordInvalid
			}
			return errArchiveInvalid
		}
		if len(plain) > 0 {
			if _, err := bw.Write(plain); err != nil {
				return err
			}
		}
		if isFinal {
			// Ensure there are no trailing unauthenticated bytes.
			if _, err := r.ReadByte(); err != io.EOF {
				return errArchiveInvalid
			}
			break
		}
		if chunkIndex == math.MaxUint32 {
			return errArchiveInvalid
		}
		chunkIndex++
	}
	return bw.Flush()
}

func makeStreamNonce(prefix []byte, index uint32) []byte {
	nonce := make([]byte, 12)
	copy(nonce[:8], prefix)
	binary.BigEndian.PutUint32(nonce[8:], index)
	return nonce
}

func makeStreamAAD(index uint32, isFinal bool) []byte {
	aad := make([]byte, len(encryptedMagicV2)+5)
	copy(aad, encryptedMagicV2)
	binary.BigEndian.PutUint32(aad[len(encryptedMagicV2):], index)
	if isFinal {
		aad[len(aad)-1] = 1
	}
	return aad
}

func isEncryptedBackup(raw []byte) bool {
	return bytes.HasPrefix(raw, encryptedMagicV2) || bytes.HasPrefix(raw, encryptedMagicV1)
}

func backupAEAD(password string, salt []byte) (cipher.AEAD, error) {
	key := argon2.IDKey([]byte(password), salt, 1, 64*1024, 4, 32)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// writeBytes writes a uint32 length prefix followed by the bytes. It returns
// an error instead of truncating the length when b exceeds the uint32 range.
func writeBytes(w io.Writer, b []byte) error {
	if uint64(len(b)) > maxEncryptedSegmentBytes {
		return fmt.Errorf("backup encrypted segment too large: %d bytes exceeds uint32 length prefix", len(b))
	}
	if err := binary.Write(w, binary.BigEndian, uint32(len(b))); err != nil {
		return err
	}
	_, err := w.Write(b)
	return err
}

// readBytes reads a uint32 length prefix and returns the segment. max bounds
// the allocation: a malformed header claiming a huge size is rejected before
// memory is allocated, instead of attempting a multi-gigabyte make.
func readBytes(r io.Reader, max uint64) ([]byte, error) {
	var size uint32
	if err := binary.Read(r, binary.BigEndian, &size); err != nil {
		return nil, err
	}
	if uint64(size) > max {
		return nil, fmt.Errorf("backup encrypted segment size %d exceeds limit %d", size, max)
	}
	b := make([]byte, size)
	if _, err := io.ReadFull(r, b); err != nil {
		return nil, err
	}
	return b, nil
}
