// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

/// @title TreatEscrow v2: one gift of USDC, held until a friend claims it or it goes back to the giver after 7 days.
/// @notice No owner, no admin, no upgrade, no fees. Users never need HYPE: every function that moves money can be sent
///         by anyone (Arcto's relayer pays the gas), and each one can only pay the person it belongs to.
///         Only these ways out for a gift's money:
///         - claim: the gift's claim key signs (EIP-712) Claim(id, recipient, toTrading); the contract pays that
///           recipient, straight into their Hyperliquid trading balance (toTrading) or to their HyperEVM wallet.
///           A watcher who copies the transaction can only pay the same recipient the same way.
///         - takeBack: from the 7th day, the full amount back to the giver. Into the giver's trading balance: anyone
///           may send it (Arcto returns expired gifts automatically). To the giver's HyperEVM wallet: the giver only.
///         Gifts are made from the giver's own signature (USDC ReceiveWithAuthorization, EIP-3009) bound to the claim
///         key, or with approve + create. moveToTrading moves a signer's own HyperEVM USDC into their own trading
///         balance (the way back for money a failed step left on HyperEVM); nothing stays here.
///         Tokens sent to this contract any other way are not tracked and cannot be moved by anyone.
contract TreatEscrow {
    uint256 public constant MIN_AMOUNT = 5_000_000; // $5 (USDC, 6 decimals)
    uint256 public constant MAX_AMOUNT = 50_000_000; // $50
    uint256 public constant CLAIM_WINDOW = 7 days;
    /// Circle CoreDepositWallet destination: 0 = the Hyperliquid perps (trading) balance.
    uint32 internal constant PERPS_DEX = 0;

    uint8 internal constant OPEN = 1;
    uint8 internal constant CLAIMED = 2;
    uint8 internal constant RETURNED = 3;

    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant CLAIM_TYPEHASH = keccak256("Claim(uint256 id,address recipient,bool toTrading)");
    bytes32 internal constant NAME_HASH = keccak256("Arcto Treat");
    bytes32 internal constant VERSION_HASH = keccak256("2");
    /// Separate nonce spaces for the two signed pulls, so one kind of signature can never be used as the other.
    bytes32 internal constant CREATE_TAG = keccak256("Arcto Treat create");
    bytes32 internal constant MOVE_TAG = keccak256("Arcto Treat move");
    // secp256k1n / 2: signatures with a higher s are refused (no malleable twins).
    uint256 internal constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    struct Gift {
        address giver;
        uint96 amount;
        address claimKey;
        uint64 expiresAt;
        uint8 state;
    }

    address public immutable token;
    /// Circle's CoreDepositWallet for `token`: depositFor(recipient, amount, 0) credits recipient's trading balance.
    address public immutable depositWallet;
    uint256 public giftCount;
    mapping(uint256 => Gift) public gifts;
    uint256 private lock = 1;

    event GiftCreated(uint256 indexed id, address indexed giver, address indexed claimKey, uint256 amount, uint64 expiresAt);
    event GiftClaimed(uint256 indexed id, address indexed recipient, uint256 amount, bool toTrading);
    event GiftReturned(uint256 indexed id, address indexed giver, uint256 amount, bool toTrading);
    event MovedToTrading(address indexed owner, uint256 amount);

    error BadToken();
    error BadDepositWallet();
    error BadAmount();
    error BadKey();
    error BadRecipient();
    error NotOpen();
    error Expired();
    error NotExpired();
    error NotGiver();
    error BadSignature();
    error TransferFailed();
    error DepositFailed();
    error Locked();

    modifier nonReentrant() {
        if (lock != 1) revert Locked();
        lock = 2;
        _;
        lock = 1;
    }

    constructor(address usdc, address cdw) {
        if (usdc.code.length == 0) revert BadToken();
        (bool ok, bytes memory data) = usdc.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok || data.length < 32 || abi.decode(data, (uint256)) != 6) revert BadToken();
        if (cdw.code.length == 0) revert BadDepositWallet();
        (ok, data) = cdw.staticcall(abi.encodeWithSignature("token()"));
        if (!ok || data.length < 32 || abi.decode(data, (address)) != usdc) revert BadDepositWallet();
        token = usdc;
        depositWallet = cdw;
    }

    /// @notice Lock `amount` of the sender's USDC (approve this contract first). The sender pays the gas.
    ///         `claimKey` is the address of the one-time key carried by the gift link; its private key never reaches
    ///         this contract.
    function create(uint256 amount, address claimKey) external nonReentrant returns (uint256 id) {
        id = _open(msg.sender, amount, claimKey);
        uint256 before = _balance();
        _call(abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), amount));
        if (_balance() - before != amount) revert TransferFailed(); // no fee-on-transfer surprises
    }

    /// @notice Lock `amount` of `giver`'s USDC with the giver's signature instead of their gas. The giver signed USDC's
    ///         ReceiveWithAuthorization(giver, this contract, amount, validAfter, validBefore, createNonce(claimKey)).
    ///         The nonce binds the claim key: a copier who swaps in their own key breaks the signature. Anyone may
    ///         send it; the gift is always the giver's.
    function createWithAuthorization(
        address giver, uint256 amount, address claimKey, uint256 validAfter, uint256 validBefore, bytes calldata signature
    ) external nonReentrant returns (uint256 id) {
        id = _open(giver, amount, claimKey);
        _pull(giver, amount, validAfter, validBefore, createNonce(claimKey), signature);
    }

    /// @notice Pay an open, unexpired gift to `recipient`: into their trading balance (`toTrading`) or their HyperEVM
    ///         wallet. `signature` is the claim key's EIP-712 signature of Claim(id, recipient, toTrading). Anyone may
    ///         send this transaction; only `recipient` can receive, only the signed way.
    function claim(uint256 id, address recipient, bool toTrading, bytes calldata signature) external nonReentrant {
        Gift storage gift = gifts[id];
        if (gift.state != OPEN) revert NotOpen();
        if (block.timestamp >= gift.expiresAt) revert Expired();
        if (recipient == address(0) || recipient == address(this)) revert BadRecipient();
        if (_recover(claimDigest(id, recipient, toTrading), signature) != gift.claimKey) revert BadSignature();
        uint256 amount = gift.amount;
        gift.state = CLAIMED;
        emit GiftClaimed(id, recipient, amount, toTrading);
        _pay(recipient, amount, toTrading);
    }

    /// @notice From the end of its 7 days, an unclaimed gift goes back to its giver. Into the giver's trading balance
    ///         anyone may send it; to the giver's HyperEVM wallet only the giver.
    function takeBack(uint256 id, bool toTrading) external nonReentrant {
        Gift storage gift = gifts[id];
        if (gift.state != OPEN) revert NotOpen();
        if (block.timestamp < gift.expiresAt) revert NotExpired();
        if (!toTrading && msg.sender != gift.giver) revert NotGiver();
        address giver = gift.giver;
        uint256 amount = gift.amount;
        gift.state = RETURNED;
        emit GiftReturned(id, giver, amount, toTrading);
        _pay(giver, amount, toTrading);
    }

    /// @notice Moves `owner`'s own HyperEVM USDC into `owner`'s own trading balance, with the owner's signature
    ///         (ReceiveWithAuthorization to this contract, nonce moveNonce(salt)). Anyone may send it; the money can
    ///         only reach the owner. Nothing is kept here.
    function moveToTrading(
        address owner, uint256 amount, uint256 validAfter, uint256 validBefore, bytes32 salt, bytes calldata signature
    ) external nonReentrant {
        if (amount == 0) revert BadAmount();
        _pull(owner, amount, validAfter, validBefore, moveNonce(salt), signature);
        emit MovedToTrading(owner, amount);
        _toTrading(owner, amount);
    }

    /// @notice The EIP-712 digest the claim key signs for (id, recipient, toTrading) on this contract and chain.
    function claimDigest(uint256 id, address recipient, bool toTrading) public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
        return keccak256(abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(CLAIM_TYPEHASH, id, recipient, toTrading))));
    }

    /// @notice The USDC authorization nonce a giver signs to make a gift with `claimKey`.
    function createNonce(address claimKey) public view returns (bytes32) {
        return keccak256(abi.encode(CREATE_TAG, address(this), claimKey));
    }

    /// @notice The USDC authorization nonce an owner signs to move their own USDC to trading (`salt`: any fresh value).
    function moveNonce(bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(MOVE_TAG, address(this), salt));
    }

    function _open(address giver, uint256 amount, address claimKey) private returns (uint256 id) {
        if (amount < MIN_AMOUNT || amount > MAX_AMOUNT) revert BadAmount();
        if (claimKey == address(0)) revert BadKey();
        id = ++giftCount;
        uint64 expiresAt = uint64(block.timestamp + CLAIM_WINDOW);
        gifts[id] = Gift(giver, uint96(amount), claimKey, expiresAt, OPEN);
        emit GiftCreated(id, giver, claimKey, amount, expiresAt);
    }

    /// USDC receiveWithAuthorization: only this contract can submit it (to == msg.sender), so the pull can't be
    /// redirected; the balance must rise by exactly `amount`.
    function _pull(address from, uint256 amount, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes calldata signature) private {
        uint256 before = _balance();
        _call(abi.encodeWithSignature(
            "receiveWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)",
            from, address(this), amount, validAfter, validBefore, nonce, signature
        ));
        if (_balance() - before != amount) revert TransferFailed();
    }

    function _pay(address to, uint256 amount, bool toTrading) private {
        if (toTrading) _toTrading(to, amount);
        else _call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
    }

    /// Circle CoreDepositWallet.depositFor(to, amount, perps): it pulls exactly `amount` from here and credits `to`'s
    /// Hyperliquid trading balance. Anything else (a revert, a different pull) undoes the whole call.
    function _toTrading(address to, uint256 amount) private {
        uint256 before = _balance();
        _call(abi.encodeWithSignature("approve(address,uint256)", depositWallet, amount));
        (bool ok,) = depositWallet.call(abi.encodeWithSignature("depositFor(address,uint256,uint32)", to, amount, PERPS_DEX));
        if (!ok) revert DepositFailed();
        if (before - _balance() != amount) revert DepositFailed();
        _allowanceZero();
    }

    function _allowanceZero() private view {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSignature("allowance(address,address)", address(this), depositWallet));
        if (!ok || data.length < 32 || abi.decode(data, (uint256)) != 0) revert DepositFailed();
    }

    function _balance() private view returns (uint256) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", address(this)));
        if (!ok || data.length < 32) revert TransferFailed();
        return abi.decode(data, (uint256));
    }

    /// SafeERC20-style: the call must succeed and return nothing or exactly `true`.
    function _call(bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok) revert TransferFailed();
        if (ret.length != 0 && (ret.length != 32 || abi.decode(ret, (uint256)) != 1)) revert TransferFailed();
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address signer) {
        if (signature.length != 65) revert BadSignature();
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (uint256(s) > HALF_N || (v != 27 && v != 28)) revert BadSignature();
        signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) revert BadSignature();
    }
}
