package docker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// StreamContainerLogs follows stdout/stderr of a named container and invokes
// onLine for each complete line until ctx is cancelled or the stream ends.
// It auto-detects Docker multiplexed (8-byte header) vs raw TTY streams.
func (r *LocalRuntime) StreamContainerLogs(ctx context.Context, name string, sinceUnix int64, onLine func(string)) error {
	name = strings.TrimSpace(name)
	if name == "" || onLine == nil {
		return errors.New("container name and callback are required")
	}
	if r == nil || r.client == nil {
		return errors.New("runtime is not configured")
	}
	return r.client.streamContainerLogs(ctx, name, sinceUnix, onLine)
}

func (c *dockerAPIClient) streamContainerLogs(ctx context.Context, name string, sinceUnix int64, onLine func(string)) error {
	query := url.Values{}
	query.Set("stdout", "true")
	query.Set("stderr", "true")
	query.Set("follow", "true")
	if sinceUnix > 0 {
		query.Set("since", strconv.FormatInt(sinceUnix, 10))
	} else {
		query.Set("tail", "0")
	}
	req, err := c.newRequest(ctx, http.MethodGet, "/containers/"+url.PathEscape(name)+"/logs?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	res, err := c.eventClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return dockerNotFound{name}
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "stream container logs")
	}
	br := bufio.NewReader(res.Body)
	peek, err := br.Peek(8)
	if err == nil && isDockerStreamHeader(peek) {
		return decodeDockerLogStreamLines(br, onLine)
	}
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, bufio.ErrBufferFull) {
		return err
	}
	return scanStreamLines(br, onLine)
}

func isDockerStreamHeader(header []byte) bool {
	if len(header) < 8 {
		return false
	}
	return (header[0] == 0 || header[0] == 1 || header[0] == 2) &&
		header[1] == 0 && header[2] == 0 && header[3] == 0 &&
		binary.BigEndian.Uint32(header[4:8]) <= maxDockerLogFrameBytes
}

func scanStreamLines(r io.Reader, onLine func(string)) error {
	scanner := bufio.NewScanner(r)
	buf := make([]byte, 0, 16*1024)
	scanner.Buffer(buf, 256*1024)
	for scanner.Scan() {
		line := strings.TrimRight(scanner.Text(), "\r")
		if line != "" {
			onLine(line)
		}
	}
	return scanner.Err()
}

func decodeDockerLogStreamLines(r io.Reader, onLine func(string)) error {
	header := make([]byte, 8)
	var carry string
	const maxCarry = 16 * 1024
	for {
		if _, err := io.ReadFull(r, header); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				if carry != "" {
					onLine(carry)
				}
				return nil
			}
			return err
		}
		size := int(binary.BigEndian.Uint32(header[4:8]))
		if size <= 0 {
			continue
		}
		if size > maxDockerLogFrameBytes {
			return fmt.Errorf("docker log frame exceeds limit: %d", size)
		}
		var payload bytes.Buffer
		if _, err := io.CopyN(&payload, r, int64(size)); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil
			}
			return err
		}
		chunk := carry + payload.String()
		lines := strings.Split(chunk, "\n")
		for _, line := range lines[:len(lines)-1] {
			line = strings.TrimRight(line, "\r")
			if line != "" {
				onLine(line)
			}
		}
		carry = lines[len(lines)-1]
		if len(carry) > maxCarry {
			carry = carry[len(carry)-maxCarry:]
		}
	}
}
