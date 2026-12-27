"""Experimental, hash-guarded pycync 0.6.1 receive-buffer patch generator.
Does not install or import the generated source. Keep original source for rollback.
"""
import hashlib
EXPECTED_SHA256='69ae781716517829089c16e9a59dc2920e9a21b24e632b884b9c963b0413ff6d'
MAX_FRAME_BYTES=1024*1024

def patch_source(source):
    if hashlib.sha256(source.encode()).hexdigest()!=EXPECTED_SHA256:
        raise ValueError('Unexpected pycync source; refusing patch')
    source=source.replace('        self._packet_queue = packet_queue\n','        self._packet_queue = packet_queue\n        self._receive_buffer = bytearray()\n',1)
    start=source.index('    def data_received(self, data):')
    end=source.index('    def _log_in(self):',start)
    method=source[start:end]
    method=method.replace('        while len(data) > 0:', '''        if len(self._receive_buffer) + len(data) > 1048576:
            self._receive_buffer.clear()
            self._LOGGER.error("Cync receive buffer limit exceeded; closing connection")
            self._transport.close()
            return
        self._receive_buffer.extend(data)
        data = self._receive_buffer
        while len(data) > 0:''',1)
    method=method.replace('                if packet_length + 5 > len(data):', '''                if packet_length + 5 > 1048576:
                    self._receive_buffer.clear()
                    self._LOGGER.error("Cync frame limit exceeded; closing connection")
                    self._transport.close()
                    return
                if packet_length + 5 > len(data):''',1)
    method=method.replace('                break\n\n','                data = b""\n                break\n\n',1)
    method+='        self._receive_buffer = bytearray(data)\n\n'
    result=source[:start]+method+source[end:]
    compile(result,'tcp_manager.py','exec')
    return result
