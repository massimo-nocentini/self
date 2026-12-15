/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# ifdef INTERFACE_PRAGMAS
  # pragma interface
# endif

const fint NumRegisters = 0;
const fint NumArgRegisters = 0;
const fint NumRcvrAndArgRegisters = 0;
const fint NumIArgRegisters = 0;
const fint NumRegistersInMask = 0;

enum Location {
  no_reg = 0,
  SP = no_reg,
  NoReg = no_reg,
  UnAllocated = -10,
  IllegalLocation = -1,
  StackLocations = 100,
  EndStackLocations = 9999,
  ReceiverReg = 10000,
  ArgLocations = 10001,
  EndArgLocations = 19999,
  IReceiverReg = 20000,
  IArgLocations = 20001,
  EndIArgLocations = 29999,
  LReceiverReg = 30000,
  LArgLocations = 30001,
  EndLArgLocations = 39999,
  ResultReg = no_reg,
  CResultReg = no_reg,
  FrameReg = no_reg,
  ByteMapBaseReg = no_reg,
  LowestNonVolReg = 0,
  HighestNonVolReg = -1,
  LowestLocalNonVolReg = 0
};

inline bool  is_IArgLocation(Location r) { return  IArgLocations <= r && r <  EndIArgLocations; }
inline bool  is_LArgLocation(Location r) { return  LArgLocations <= r && r <  EndLArgLocations; }
inline bool   is_ArgLocation(Location r) { return   ArgLocations <= r && r <   EndArgLocations; }
inline bool is_StackLocation(Location r) { return StackLocations <= r && r < EndStackLocations; }

inline bool isRegister(Location) { return false; }
inline bool isStackRegister(Location r) { return is_StackLocation(r); }

inline Location  IArgLocation(fint i) { return Location( IArgLocations + i); }
inline Location  LArgLocation(fint i) { return Location( LArgLocations + i); }
inline Location   ArgLocation(fint i) { return Location(  ArgLocations + i); }
inline Location StackLocation_for_index(fint i) { return Location(StackLocations + i); }

inline fint index_for_IArgLocation(Location x) { return x - IArgLocations; }
inline fint index_for_LArgLocation(Location x) { return x - LArgLocations; }
inline fint index_for_ArgLocation(Location x)  { return x - ArgLocations; }
inline fint index_for_StackLocation(Location x){ return x - StackLocations; }

const RegisterString GloballyAllocatedMask = 0;
const RegisterString LocalMask = 0;
